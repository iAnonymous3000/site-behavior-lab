/**
 * Where the live v3 scanner differs from the published coverage boundary.
 *
 * `lib/detector-coverage-boundary.ts` enumerates what the v1 and v2 scanner
 * does not measure, and its guard reads that scanner's sources only. The
 * historical reports under `public/reports/` were produced by that scanner
 * and each one summarizes that enumeration, so it stays exactly as published.
 *
 * New scans run the v3 scanner under `lib/v3/`, which records five of those
 * surfaces and lets Service Workers run, which a sixth entry says never
 * happens. A seventh entry says every refusal is reported as one; v3 reports
 * only the refusals it recognizes. The catalog page went on telling readers "the visit does not
 * scroll" after v3 became the default live scanner, because nothing tied the
 * page to the v3 sources. This module is that tie. Each entry names a boundary
 * entry, says what a v3 report records instead, and cites source text whose
 * PRESENCE in the v3 scanner is what makes the note true.
 * `lib/v3-coverage-boundary-differences.test.ts` reads the real files, so
 * removing the scroll step, a header field, or the client-hint hook fails the
 * suite until the note is corrected.
 *
 * The check runs in the opposite direction from the boundary's own guard, on
 * purpose. A boundary entry proves an absence: this identifier is not in the
 * scanner. A difference proves a presence: this is the line that does it. The
 * same test also holds the boundary's absence claims against the v3 sources,
 * so a surface v3 starts to instrument cannot stay listed as unmeasured
 * without a note here.
 *
 * Pure data with no imports, so the catalog page can render it at build time.
 */

export type CoverageBoundaryV3Evidence = {
  /** Repo-relative path of the v3 source file. */
  readonly file: string;
  /** Text that must appear in that file, verbatim. */
  readonly text: string;
};

export type CoverageBoundaryV3Difference = {
  /** The coverage-boundary entry this note corrects for v3 reports. */
  readonly entryId: string;
  /** What a v3 report records instead, and what the entry still gets right. */
  readonly note: string;
  /** The v3 source text that makes the note true. Never empty. */
  readonly evidence: readonly CoverageBoundaryV3Evidence[];
};

const RUN_ARM = "lib/v3/scanner/run-arm.ts";
const SCROLL_PHASE = "lib/v3/scanner/scroll-phase.ts";
const CDP_SESSION = "lib/v3/scanner/cdp-session.ts";
const CDP_NETWORK = "lib/v3/scanner/cdp-network.ts";
const CDP_WORKERS = "lib/v3/scanner/cdp-workers.ts";
const FINGERPRINT_PROBE = "lib/v3/probes/fingerprint-probe.ts";
const KEYSTROKE_PROBE = "lib/v3/probes/keystroke-probe.ts";

/**
 * In the order the boundary lists the entries, so the catalog page reads top
 * to bottom the same way in both places.
 */
export const COVERAGE_BOUNDARY_V3_DIFFERENCES: readonly CoverageBoundaryV3Difference[] = [
  {
    entryId: "below-fold-and-lazy-loaded",
    note:
      "After loading the page and handling any consent choice, a v3 visit normally requests scrolls to 35%, 70%, and 100% of the initial document height, pausing 200 milliseconds at each step, and then waits three seconds from sbl-v3.37.0 (two from sbl-v3.34.0, previously 1.2). The scroll phase groups requests by when they began. From sbl-v3.6.0, Chromium must confirm that a long page moved down to at least its original bottom or that a short page still fit. An incomplete scroll rules out a comparison. The scanner does not follow new content below the original target. A completed scroll cannot show that every section was visible or that all delayed content loaded. The visit does not hover. It can click consent controls and focus and type in form fields. Check the report conditions to see whether scrolling was requested and the phase list to see whether it completed.",
    evidence: [
      { file: SCROLL_PHASE, text: "const steps = [0.35, 0.7, 1.0];" },
      { file: SCROLL_PHASE, text: "window.scrollTo(0, Math.round(docHeight * frac));" },
      { file: SCROLL_PHASE, text: "await sleep(200, signal);" },
      { file: SCROLL_PHASE, text: "export const SCROLL_DWELL_MS = 3_000;" },
      { file: SCROLL_PHASE, text: "await sleep(Math.min(dwellMs, SCROLL_DWELL_MS), signal);" },
      { file: RUN_ARM, text: "const scrollDwellMs = options.scrollDwellMs ?? SCROLL_DWELL_MS;" },
      { file: CDP_SESSION, text: 'cdp.send("Page.getLayoutMetrics")' },
      { file: SCROLL_PHASE, text: 'reason: "scroll-depth-unverified"' },
      { file: RUN_ARM, text: 'runScrollPhaseV3(startPhase("scroll-interaction"),' },
      { file: RUN_ARM, text: "activeCollector.setPhase(name);" },
      { file: SCROLL_PHASE, text: 'if (!enabled || phase.loadOutcome !== "ok" || phase.deadlineExceeded) {' },
      { file: KEYSTROKE_PROBE, text: "item.el.focus();" },
      { file: KEYSTROKE_PROBE, text: 'item.el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));' }
    ]
  },
  {
    entryId: "script-to-request-causality",
    note:
      "A v3 report records more of the initiator that Chromium reported for a request: its type, and for a request made by script the address and domain of the script and up to ten frames of its call stack, with the line, column, and function name of each frame. From v3.33, the scanner marks shortened stacks. Earlier stacks with ten frames can omit the starting script. It also records the frame the request came from and, for a request made by a dedicated worker, that a worker made it. That is still attribution and not causation, for the reasons the entry gives: a script on the stack may have been told what to fetch by another script.",
    evidence: [
      { file: CDP_NETWORK, text: "function parseInitiator(raw: unknown, frameId?: string): RequestInitiatorV3 | null {" },
      { file: CDP_NETWORK, text: "while (stack && depth < 4) {" },
      { file: CDP_NETWORK, text: "...(frames.length > 0 ? { callStack: frames, callStackTruncated: truncated || !!stack } : {})," },
      { file: CDP_NETWORK, text: "return parsed ? { ...parsed, workerType } : { type: \"other\" as const, workerType };" }
    ]
  },
  {
    entryId: "response-header-policy-declarations",
    note:
      "A v3 report records the Set-Cookie header count. From scanner 3.28 it can also count explicit rejections on direct responses. The allowlist includes Cache-Control, Access-Control-Allow-Origin, Referrer-Policy and Clear-Site-Data values. It also covers the presence of an ETag, an Access-Control-Allow-Credentials value of true, a Content-Security-Policy, a Permissions-Policy or Feature-Policy, and a Strict-Transport-Security header. It keeps no other response header. For Content-Security-Policy, Permissions-Policy, and Strict-Transport-Security it records presence only, so what such a policy allows is still not in a report.",
    evidence: [
      { file: CDP_NETWORK, text: "merged.setCookieCount = Math.max(merged.setCookieCount ?? 0, count);" },
      { file: CDP_NETWORK, text: "row.responseHeaders.blockedSetCookieCount = response.blocked;" },
      { file: CDP_NETWORK, text: 'if (headers["cache-control"]) out.cacheControl = headers["cache-control"].slice(0, 128);' },
      { file: CDP_NETWORK, text: 'if (headers["etag"]) out.etagPresent = true;' },
      { file: CDP_NETWORK, text: 'if (headers["content-security-policy"]) out.contentSecurityPolicyPresent = true;' },
      { file: CDP_NETWORK, text: 'if (headers["permissions-policy"] || headers["feature-policy"]) out.permissionsPolicyPresent = true;' },
      { file: CDP_NETWORK, text: 'if (headers["strict-transport-security"]) out.strictTransportSecurityPresent = true;' },
      { file: CDP_NETWORK, text: 'if (headers["referrer-policy"]) out.referrerPolicy = headers["referrer-policy"].slice(0, 64);' },
      { file: CDP_NETWORK, text: 'if (headers["clear-site-data"]) out.clearSiteData = headers["clear-site-data"].slice(0, 128);' }
    ]
  },
  {
    entryId: "navigation-hop-attribution",
    note:
      "A v3 report records a redirected request as one row ending at the last recorded address. It includes the earlier addresses in order, up to 20 from scanner 3.29 and 16 in earlier scans. From scanner 3.38 each earlier address also has a method category and a redirect status when available. Earlier files do not establish intermediate methods, statuses or bodies. The row can carry the frame identifier. When the request or redirect budget runs out, the visit can be missing hops.",
    evidence: [
      { file: CDP_NETWORK, text: "existing.redirectChain.length >= 20" },
      { file: CDP_NETWORK, text: "existing.redirectChain.push(existing.rawUrl);" },
      { file: CDP_NETWORK, text: "redirectChain: [...entry.redirectChain]," },
      { file: CDP_NETWORK, text: "...(frameId ? { frameId } : {})" },
      { file: CDP_NETWORK, text: "export const MAX_V3_REQUESTS = 1_500;" }
    ]
  },
  {
    entryId: "client-hints",
    note:
      "A v3 visit observes calls to navigator.userAgentData.getHighEntropyValues in the page and its frames. From scanner 3.27, only calls requesting a recognized high-entropy hint contribute to the count, script domains and realms. The finding lists standard names from those arrays without their returned values. Earlier scanners pooled callers. From scanner 3.26, repeated names cannot crowd out another hint in the same array. The first request for each recognized high-entropy hint survives a full event log. Client-hint request headers are still not kept. The only request headers a v3 report retains are Sec-GPC, DNT, Origin, the origin of the Referer, Sec-Fetch-Site, and Sec-Fetch-Mode.",
    evidence: [
      {
        file: FINGERPRINT_PROBE,
        text: 'wrapMethod(Object.getPrototypeOf(navigator.userAgentData), "getHighEntropyValues", "clientHints.getHighEntropyValues", (_u, args) => {'
      },
      { file: FINGERPRINT_PROBE, text: "const ALLOWED_CLIENT_HINTS = new Set([" },
      { file: FINGERPRINT_PROBE, text: "if (Array.isArray(args[0])) {" },
      { file: FINGERPRINT_PROBE, text: "if (allowedHints.has(hint)) hints.add(hint);" },
      { file: FINGERPRINT_PROBE, text: "if (newHint) hintExamples.add(event);" },
      { file: FINGERPRINT_PROBE, text: "for (const e of hintExamples) if (!retained.has(e)) append(thresholdEvidence, copy(e));" },
      { file: FINGERPRINT_PROBE, text: "if (!names.some(name => HIGH_ENTROPY_HINTS.has(name))) continue;" },
      { file: FINGERPRINT_PROBE, text: "count: hintRequests.length," },
      { file: FINGERPRINT_PROBE, text: "...collectMeta(hintRequests)," },
      { file: CDP_NETWORK, text: 'if (headers["sec-gpc"]) out.secGpc = headers["sec-gpc"].slice(0, 16);' },
      { file: CDP_NETWORK, text: 'if (headers["sec-fetch-mode"]) out.secFetchMode = headers["sec-fetch-mode"].slice(0, 32);' }
    ]
  },
  {
    entryId: "cross-realm-canvas",
    note:
      "A v3 visit lets service workers run and lists each registration's scope, script address and state. The scanner checks service worker startup and compares two browser records of the requests. Shared worker traffic is visible only after attachment, so its coverage stays partial. Neither check establishes complete fingerprinting coverage.",
    evidence: [
      { file: RUN_ARM, text: 'serviceWorkers: "allow",' },
      { file: CDP_WORKERS, text: "buildServiceWorkers(): ServiceWorkerRecordV3[] {" },
      { file: RUN_ARM, text: "await waitForScanOperationV3(session.watchSharedWorkers(browserContextId), signal);" },
      { file: RUN_ARM, text: "if (counts.sharedWorkerCount > 0) return true;" },
      { file: "lib/v3/scanner/background-worker-network.ts", text: "this.count(worker.url(), request.method(), request.url(), -1);" },
      { file: "lib/v3/scanner/background-worker-network.ts", text: "if (!target.enabled || !target.cacheDisabled || !target.bootstrap ||" },
      { file: RUN_ARM, text: "const unobservedServiceWorkers = Math.max(serviceWorkers.length, captured.serviceWorkerTargetIds.size," },
      { file: RUN_ARM, text: "dedicated - Math.min(supplementalWorkers.installed, collected.readableDedicatedWorkers)" }
    ]
  },
  {
    entryId: "bot-wall-evasion",
    note:
      "A v3 visit reports a refusal as the finding only when it recognizes a challenge or bot-wall page: it then reports the visit as one and skips the rest of it. A refusal it does not recognize can appear as an HTTP error or as an ordinary page. Either way the refusal is not worked around.",
    evidence: [
      { file: RUN_ARM, text: 'loadOutcome = "http-error";' },
      { file: RUN_ARM, text: 'loadOutcome = isConsentWall ? "consent-wall" : "bot-wall";' },
      { file: RUN_ARM, text: "if (subjectState === SUSPECTED_CHALLENGE_OR_SOFT_BLOCK_STATE) {" }
    ]
  }
];

/**
 * Check the notes against real source text.
 *
 * Separated from the test so the check itself is testable: a guard that has
 * never been shown to fail is not evidence of anything.
 *
 * @param readSource returns the text of a repo-relative file, or undefined
 *   when the file does not exist.
 */
export function coverageBoundaryV3DifferenceProblems(
  differences: readonly CoverageBoundaryV3Difference[],
  boundaryEntryIds: readonly string[],
  readSource: (file: string) => string | undefined
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();

  for (const difference of differences) {
    if (!boundaryEntryIds.includes(difference.entryId)) {
      problems.push(`${difference.entryId}: no coverage-boundary entry has this id`);
    }
    if (seen.has(difference.entryId)) {
      problems.push(`${difference.entryId}: listed twice`);
    }
    seen.add(difference.entryId);
    if (difference.note.trim().length < 40) {
      problems.push(`${difference.entryId}: the note must say what a v3 report records`);
    }
    if (difference.evidence.length === 0) {
      problems.push(`${difference.entryId}: a difference must cite the v3 source that makes it true`);
    }
    for (const evidence of difference.evidence) {
      const source = readSource(evidence.file);
      if (source === undefined) {
        problems.push(`${difference.entryId}: cites ${evidence.file}, which does not exist`);
      } else if (!source.includes(evidence.text)) {
        problems.push(
          `${difference.entryId}: ${evidence.file} no longer contains ${JSON.stringify(evidence.text)}. Correct the note, then the citation.`
        );
      }
    }
  }

  const order = differences.map((difference) => boundaryEntryIds.indexOf(difference.entryId));
  if (order.every((index) => index >= 0) && order.some((index, position) => position > 0 && index < order[position - 1])) {
    problems.push("the differences must follow the order of the coverage boundary");
  }

  return problems;
}

/**
 * Boundary entries whose "not instrumented" claim the v3 sources contradict
 * with no difference recorded for them.
 *
 * `absentIdentifiersByEntryId` is each boundary entry's own list. An
 * identifier that appears in the v3 scanner means v3 touches that surface, so
 * the entry needs a note here saying what v3 records.
 */
export function coverageBoundaryV3UnrecordedInstrumentation(
  absentIdentifiersByEntryId: Readonly<Record<string, readonly string[]>>,
  differences: readonly CoverageBoundaryV3Difference[],
  v3SourceText: string
): string[] {
  const recorded = new Set(differences.map((difference) => difference.entryId));
  const problems: string[] = [];
  for (const [entryId, identifiers] of Object.entries(absentIdentifiersByEntryId)) {
    if (recorded.has(entryId)) continue;
    for (const identifier of identifiers) {
      if (v3SourceText.includes(identifier)) {
        problems.push(
          `${entryId}: the boundary says this surface is not instrumented, but ${identifier} appears in the v3 scanner source. Add a v3 difference for it.`
        );
      }
    }
  }
  return problems;
}

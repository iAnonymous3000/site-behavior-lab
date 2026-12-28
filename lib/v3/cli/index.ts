/**
 * Standalone Site Behavior Lab v3 CLI (`sbl`).
 *
 * Commands:
 *   sbl scan <url>     Run a live v3 concurrent CDP scan with optional baseline diff, SARIF/Markdown output, and CI `--fail-on` policy gates
 *   sbl diff <a> <b>   Compare two archived ScanReportV3 JSON files (temporal or staging-vs-prod)
 *   sbl verify <file>  Offline verification of schema, redaction fixed-point, and canonical SHA-256 digest
 *   sbl catalog [q]    Search the 150+ global entity catalog from the terminal
 */

import { parseStrictJson } from "../../strict-json";
import { normalizeHttpUrlInput } from "../../url-normalization";
import { randomBytes } from "node:crypto";
import { access, constants, mkdir, open, readFile, realpath, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { getCatalogDirectoryV3 } from "../dev-mode";
import { serializeV3ReportForDownload } from "../public-report";
import { pageMappingV3, type PageMappingV3 } from "../runtime/visit-pair";
import { compareReportViewsV3, publicDiffV3 } from "../runtime/public-diff";
import { evaluateRepeatV3 } from "../runtime/repeat-check";
import type { ScanRequestV3, ScanSiteV3Deps } from "../scanner";
import { SCANNER_V3_VERSION } from "../scanner/version";
import type { ComparisonAxisV3, ScanDeviceV3, ScanRegionIdV3, ScanReportV3 } from "../schema";
import { formatLoadOutcomeV3 } from "../schema";
import { validateReportEvidenceV3 } from "../summary-evidence";
import {
  evaluateBaselineGateV3,
  evaluatePolicyGatesV3,
  formatDiffMarkdownV3,
  humanTextV3,
  formatReportMarkdownV3,
  isRetiredFailOnRuleV3,
  policyViolationsV3,
  validateFailOnRulesV3,
  verifyReportV3Json,
  type PolicyGateEvaluationV3,
  type PolicyGateScopeV3,
  type PolicyGateViolationV3
} from "./formatters";
import { diffToSarifV3, reportToSarifV3 } from "./sarif";

export type CliOutputFormatV3 = "json" | "markdown" | "sarif";

function isCliOutputFormatV3(value: string): value is CliOutputFormatV3 {
  return value === "json" || value === "markdown" || value === "sarif";
}

// scan and diff refuse a --format value they cannot write in the same words.
function invalidFormatMessageV3(value: string): string {
  return `Invalid --format value: ${value} (expected json, markdown, or sarif)\n`;
}

export function formatInvalidFailOnRulesStderrV3(invalidRules: readonly PolicyGateViolationV3[]): string {
  const lines = [`\nInvalid --fail-on ${invalidRules.length === 1 ? "rule" : "rules"}:\n`];
  for (const v of invalidRules) {
    lines.push(`  - [${v.rule}] ${v.message}\n`);
  }
  return lines.join("");
}

async function resolveCanonicalFilePath(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath);
  try {
    return await realpath(resolved);
  } catch {
    try {
      const parentReal = await realpath(path.dirname(resolved));
      return path.join(parentReal, path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

/**
 * Detect whether two file paths refer to the same underlying file — across
 * relative paths, symlinks, case-insensitive filesystems, AND hard links
 * (matching `dev` + `ino` via `stat(..., { bigint: true })`).
 */
async function refersToSameFile(pathA: string, pathB: string): Promise<boolean> {
  const [canonA, canonB] = await Promise.all([
    resolveCanonicalFilePath(pathA),
    resolveCanonicalFilePath(pathB)
  ]);
  if (canonA === canonB) return true;
  try {
    const [statA, statB] = await Promise.all([
      stat(pathA, { bigint: true }),
      stat(pathB, { bigint: true })
    ]);
    if (statA.ino !== BigInt(0) && statA.dev === statB.dev && statA.ino === statB.ino) {
      return true;
    }
  } catch {
    // At least one file does not exist yet; canonical path equality above covers it.
  }
  return false;
}

function toSarifArtifactUri(saveReportPath: string): string {
  const rel = path.relative(process.cwd(), path.resolve(saveReportPath));
  const preferred = rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) ? rel : path.basename(saveReportPath);
  return preferred.replace(/\\/g, "/").replace(/^\.\//, "");
}

export type SblCliDeps = {
  scanImpl?: (req: ScanRequestV3, deps?: ScanSiteV3Deps) => Promise<ScanReportV3>;
  closeBrowserImpl?: () => Promise<void>;
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
};

const VALID_COMPARISONS = new Set<ComparisonAxisV3>([
  "shields-standard",
  "shields-aggressive",
  "gpc"
]);

const VALID_REGIONS = new Set<ScanRegionIdV3>(["auto", "us-east", "eu-central", "ap-northeast"]);

export const SBL_CLI_HELP = `Site Behavior Lab CLI (${SCANNER_V3_VERSION})

Usage:
  sbl scan <url> [options]
  sbl record <public-url> --output <new-file.json>
                                    Local only. Load and scroll once with script observation. No typing or consent action.
                                    Use only on pages you may test. Open the private file in /investigate/.
  sbl journey <https-url> [other same-origin URLs] --output <new-file.json>
  sbl journey --plan <plan.json> [--allow-choices] --output <new-file.json>
                                    Local visits from your network. Review the plan before allowing a settings change.
  sbl actions --plan <plan.json> --allow-actions [--allow-choices] [--allow-loopback] --output <new-file.json>
                                    Authorized activity tests. Test both choices in separate fresh profiles.
                                    Loopback is only for a controlled fixture. Keep the plan to read the recording.
  sbl findings <file.json> [--plan <plan.json>] [--expected-sha256 <hex>] [--format json|markdown]
                                    Offline. Recompute results and evidence pointers from the saved observations.
  sbl check <file.json> --disclosure cited --study <number> [--passage <id> --test <type>]
                                    Offline. List available passages or check one against the recorded visits.
  sbl evidence-mcp <file.json>     Local read-only MCP over stdio for a single study or private case.
    --disclosure references         MCP only. Share passage IDs and test types. Open findings yourself with check.
  For online studies and cases, findings, check and evidence-mcp also accept
    --disclosure reduced|cited      Counts by default. Cited includes site names and statements. Clients may share data.
    --trusted-key <file.json>       Require every study signed by this scanner key.
    --checkpoint <hex>              Require an exact current private case checkpoint.
    --expected-sha256 <hex>         Pin the exact input file bytes.
  sbl diff <before.json> <after.json> [options]
  sbl repeat <baseline.json> <first.json> <repeat.json> [--map-pages <baseline-url> <current-url>]
                                    Offline JSON. A mismatched series exits 3. In a valid series any alert exits 2, gaps alone exit 3.
  sbl summary <report.json>
  sbl verify <report.json> [--expected-sha256 <hex>] [--manifest <manifest.json>] [--json]
  sbl catalog [query] [--json]

Scan options:
  --device <desktop|mobile>         Browser device profile (default: desktop)
  --region <auto|us-east|eu-central|ap-northeast>  Regional locale/timezone profile
  --compare <axes>                  Comma-separated concurrent arms (shields-standard,shields-aggressive,gpc)
  --scenario <name>                  Bind a local, public scenario label to this report. Use the same label for matching reduced page identities.
  --map-pages <before> <after>       With --diff, name two exact HTTP(S) pages for a cross-origin comparison.
  --typing-scenario <name>           Test only inputs marked data-sbl-scenario="<name>". Requires exercise and enables the keystrokes gate.
  --no-typing                       Skip synthetic typing. Local scans type by default. Use only on pages you may test.
  --format <json|markdown|sarif>    Output format (default: markdown)
  --output <path>                   Write formatted output to a file
  --save-report <path>              Also write redacted ScanReportV3 JSON to a file
  --diff <baseline.json>            Compare scan result against a baseline ScanReportV3 JSON file
  --fail-on <rules>                 Comma-separated CI policy gates (keystrokes,keystrokes-if-present,cname,sgtm,fingerprinting,beacon-pii,third-parties>20,new-entities,regressions; in V1 the typing-test regression rule compares leak counts)
                                    The sgtm rule matches same-site GA4, Meta, TikTok or Zaraz request patterns.
  --scope <lead|all>                Apply visit checks and SARIF findings to the lead visit (default) or all visits.
                                    Baseline rules always compare only the two lead visits.
  --fail-on-insufficient-evidence   With --diff, exit with code 3 when the baseline comparison lacks comparable evidence
  --index                           Persist report into local v3 store & SQLite corpus index
  --allow-loopback                  Permit scanning localhost/127.0.0.1 staging servers

Diff options:
  --map-pages <before> <after>       Declare the baseline and current pages for a cross-origin comparison.
  --format <markdown|json|sarif>    Output format (default: markdown)
  --output <path>                   Write output to a file
  --fail-on-regression              Exit with code 2 on a regression alert, or code 3 on insufficient comparable evidence

Exit codes:
  0  Pass (and baseline comparable when regression gate is enabled)
  1  Invocation or runtime error, including a historical file passed to verify
  2  Policy violation, observed regression alert, or failed report or reference verification
  3  Unevaluable check or baseline comparison (insufficient evidence)
     For record, journey and actions, the file was saved with gaps.
`;

/** A following flag must not silently become the value of an earlier one. */
function missingOptionValue(args: string[], i: number, flags: string[], err: (s: string) => void): boolean {
  const flag = args[i];
  if (!flags.includes(flag)) return false;
  const count = flag === "--map-pages" ? 2 : 1;
  for (let offset = 1; offset <= count; offset++) {
    const value = args[i + offset];
    if (!value?.trim() || value.startsWith("-")) {
      err(`${flag} requires ${count === 1 ? "a value" : "two values"}.\n`);
      return true;
    }
  }
  return false;
}

// Verification must retain exact input bytes for hashing and machine output.
// Keep each human-readable field on one terminal line.
function terminalField(value: unknown): string {
  return humanTextV3(String(value)).replaceAll("\n", "�");
}

/** Abort before Chromium disconnects. Otherwise a requested stop can look
 * like a crash and cause a second visit. Keep listeners through cleanup. */
async function withVisitSignals(err: (s: string) => void, run: (signal: AbortSignal) => Promise<number>) {
  const stop = new AbortController();
  const interrupt = () => {
    if (stop.signal.aborted) return;
    stop.abort(new Error("Visit interrupted by the operator."));
    err("Interrupted. Stopping visits and finishing local cleanup.\n");
  };
  const names = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const name of names) process.once(name, interrupt);
  try {
    return await run(stop.signal);
  } finally {
    for (const name of names) process.off(name, interrupt);
  }
}

export async function runSblCli(argv: readonly string[], deps: SblCliDeps = {}): Promise<number> {
  const out = deps.stdout ?? ((s: string) => process.stdout.write(s));
  const writeError = deps.stderr ?? ((s: string) => process.stderr.write(s));
  const err = (s: string) => writeError(humanTextV3(s));

  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    out(SBL_CLI_HELP);
    return 0;
  }
  if (argv[0] === "--version" || argv[0] === "-v") {
    out(`${SCANNER_V3_VERSION}\n`);
    return 0;
  }

  const [command, ...rest] = argv;
  if (command === "scan") return withVisitSignals(err, signal => handleScanCommand(rest, deps, out, err, signal));
  if (command === "journey") return withVisitSignals(err, async signal =>
    (await import("./journey")).journeyCommand(rest, out, err, signal));
  if (command === "actions") return withVisitSignals(err, async signal =>
    (await import("./actions")).actionsCommand(rest, out, err, signal));
  if (command === "findings") return (await import("./journey")).findingsCommand(rest, out, err);
  if (command === "check") return (await import("./private-mcp")).checkCommand(rest, out, err);
  if (command === "evidence-mcp") return (await import("./private-mcp")).privateMcpCommand(rest, err);
  if (command === "record") return withVisitSignals(err, async signal =>
    (await import("./record")).recordCommand(rest, deps, out, err, signal));
  if (command === "diff") return handleDiffCommand(rest, out, err);
  if (command === "repeat") return handleRepeatCommand(rest, out, err);
  if (command === "summary") return handleSummaryCommand(rest, out, err);
  if (command === "verify") return handleVerifyCommand(rest, out, err);
  if (command === "catalog") return handleCatalogCommand(rest, out, err);

  err(`Unknown command: ${command}\n\n${SBL_CLI_HELP}`);
  return 1;
}

async function handleScanCommand(
  args: string[],
  deps: SblCliDeps,
  out: (s: string) => void,
  err: (s: string) => void,
  signal: AbortSignal
): Promise<number> {
  const url = args[0] && !args[0].startsWith("-") ? args[0] : "";
  if (!url) {
    err("Usage: sbl scan <url> [options]\n");
    return 1;
  }

  let device: ScanDeviceV3 = "desktop";
  let region: ScanRegionIdV3 = "auto";
  let format: CliOutputFormatV3 = "markdown";
  let outputPath: string | null = null;
  let saveReportPath: string | null = null;
  let diffBaselinePath: string | null = null;
  let indexLocally = false;
  let allowLoopback = false;
  let activeInputProbe = true;
  let typingScenario: string | undefined;
  let comparisonScenario: string | undefined;
  let mapping: PageMappingV3 | undefined;
  let failOnInsufficientEvidence = false;
  let scope: PolicyGateScopeV3 = "lead";
  const comparisons: ComparisonAxisV3[] = [];
  const failOnRules: string[] = [];

  for (let i = 1; i < args.length; i += 1) {
    const flag = args[i];
    if (missingOptionValue(args, i, [
      "--output", "--save-report", "--diff", "--format", "--fail-on", "--compare", "--scope",
      "--device", "--region", "--scenario", "--typing-scenario", "--map-pages"
    ], err)) return 1;
    if ((flag === "--fail-on" || flag === "--compare") && !args[i + 1].split(",").some(piece => piece.trim())) {
      err(`${flag} requires at least one nonempty value.\n`);
      return 1;
    }
    if (flag === "--device" && args[i + 1]) {
      const val = args[++i];
      if (val !== "desktop" && val !== "mobile") {
        err(`Invalid --device value: ${val} (expected desktop or mobile)\n`);
        return 1;
      }
      device = val;
    } else if (flag === "--region" && args[i + 1]) {
      const val = args[++i] as ScanRegionIdV3;
      if (!VALID_REGIONS.has(val)) {
        err(`Invalid --region value: ${val}\n`);
        return 1;
      }
      region = val;
    } else if (flag === "--scenario") {
      comparisonScenario = args[++i];
      if (!comparisonScenario || !/^[a-z][a-z0-9-]{0,47}$/.test(comparisonScenario)) {
        err("Use a short public scenario label, such as checkout.\n");
        return 1;
      }
    } else if (flag === "--map-pages") {
      try {
        mapping = pageMappingV3(args[++i], args[++i]);
      } catch (error) {
        err(`${(error as Error).message}\n`);
        return 1;
      }
    } else if (flag === "--typing-scenario") {
      typingScenario = args[++i];
      if (!typingScenario || !/^[a-z][a-z0-9-]{0,47}$/.test(typingScenario)) {
        err("Use a short lowercase test name for --typing-scenario, such as signup.\n");
        return 1;
      }
    } else if (flag === "--no-typing") {
      activeInputProbe = false;
    } else if (flag === "--compare" && args[i + 1]) {
      for (const piece of args[++i].split(",")) {
        const ax = piece.trim() as ComparisonAxisV3;
        if (!ax) continue;
        if (!VALID_COMPARISONS.has(ax)) {
          err(`Invalid --compare axis: ${ax}\n`);
          return 1;
        }
        if (!comparisons.includes(ax)) comparisons.push(ax);
      }
    } else if (flag === "--format" && args[i + 1]) {
      const val = args[++i];
      if (!isCliOutputFormatV3(val)) {
        err(invalidFormatMessageV3(val));
        return 1;
      }
      format = val;
    } else if (flag === "--output" && args[i + 1]) {
      outputPath = args[++i];
    } else if (flag === "--save-report" && args[i + 1]) {
      saveReportPath = args[++i];
    } else if (flag === "--diff" && args[i + 1]) {
      diffBaselinePath = args[++i];
    } else if (flag === "--scope") {
      const value = args[++i];
      if (value !== "lead" && value !== "all") {
        err(`Invalid --scope value: ${value || "(missing)"} (expected lead or all)\n`);
        return 1;
      }
      scope = value;
    } else if (flag === "--fail-on" && args[i + 1]) {
      for (const piece of args[++i].split(",")) {
        const trimmed = piece.trim();
        if (!trimmed) continue;
        if (isRetiredFailOnRuleV3(trimmed)) {
          err(`Invalid --fail-on rule "${trimmed}": this rule was retired because consent scores were removed.\n`);
          return 1;
        }
        failOnRules.push(trimmed);
      }
    } else if (flag === "--fail-on-insufficient-evidence") {
      failOnInsufficientEvidence = true;
    } else if (flag === "--index") {
      indexLocally = true;
    } else if (flag === "--allow-loopback") {
      allowLoopback = true;
    } else {
      err(`Unknown option: ${flag}\n`);
      return 1;
    }
  }

  if (mapping && !diffBaselinePath) {
    err("--map-pages requires --diff and a baseline file.\n");
    return 1;
  }
  if (typingScenario) {
    if (!activeInputProbe || failOnRules.some(rule => rule.toLowerCase() === "keystrokes-if-present")) {
      err("A named typing scenario requires an exercised field.\n");
      return 1;
    }
    if (!failOnRules.some(rule => rule.toLowerCase() === "keystrokes")) failOnRules.push("keystrokes");
  }
  const invalidFailOnRules = validateFailOnRulesV3(failOnRules);
  if (invalidFailOnRules.length > 0) {
    err(formatInvalidFailOnRulesStderrV3(invalidFailOnRules));
    return 1;
  }
  const baselineRule = failOnRules.map(rule => rule.toLowerCase())
    .find(rule => rule === "regressions" || rule === "new-entities");
  if (!diffBaselinePath && (baselineRule || failOnInsufficientEvidence)) {
    err(`${baselineRule ? "--fail-on " + baselineRule : "--fail-on-insufficient-evidence"} requires --diff <baseline.json> to compare against.\n`);
    return 1;
  }

  if (diffBaselinePath) {
    if (saveReportPath && (await refersToSameFile(saveReportPath, diffBaselinePath))) {
      err(
        `Refusing to overwrite baseline: --save-report (${saveReportPath}) and --diff (${diffBaselinePath}) refer to the same file.\n`
      );
      return 1;
    }
    if (outputPath && (await refersToSameFile(outputPath, diffBaselinePath))) {
      err(
        `Refusing to overwrite baseline: --output (${outputPath}) and --diff (${diffBaselinePath}) refer to the same file.\n`
      );
      return 1;
    }
  }
  if (saveReportPath && outputPath && (await refersToSameFile(saveReportPath, outputPath))) {
    err(
      `Refusing to overwrite saved report: --output (${outputPath}) and --save-report (${saveReportPath}) refer to the same file.\n`
    );
    return 1;
  }

  // Offline commands do not need Playwright or the live scanner's network stack.
  const { applyRegionalProfileV3 } = await import("../runtime/worker-dispatch");
  const { scanSiteV3, closeSharedBrowserV3 } = await import("../scanner");
  const req = applyRegionalProfileV3(
    {
      url,
      device,
      comparisons,
      activeInputProbe,
      acquisition: "cli"
    },
    region
  );

  const scanFn = deps.scanImpl ?? scanSiteV3;
  const closeFn = deps.closeBrowserImpl ?? closeSharedBrowserV3;

  try {
    const baseline = diffBaselinePath ? await loadReportJsonFile(diffBaselinePath) : null;
    const requested = mapping && normalizeHttpUrlInput(req.url);
    if (mapping && (baseline?.targetUrl !== mapping.baseline || !requested?.ok || requested.url.href !== mapping.current)) {
      err("The scan and baseline must match the declared environment mapping before the visit.\n");
      return 1;
    }
    try {
      await checkOutputPaths([saveReportPath, outputPath]);
    } catch {
      err("Cannot prepare output. Choose file paths with writable parent directories. No visit started.\n");
      return 1;
    }
    signal.throwIfAborted();
    const report = await scanFn(req, {
      signal, cliHandlesSignals: true,
      ...(comparisonScenario ? { comparisonScenario } : {}),
      ...(allowLoopback ? { allowTargetLoopback: true } : {}),
      ...(typingScenario ? { typingScenario } : {})
    });
    signal.throwIfAborted();
    if (report.leadArm.loadOutcome !== "ok") {
      err(`Lead visit: ${formatLoadOutcomeV3(report.leadArm.loadOutcome)}. Review coverage before interpreting results.\n`);
    }

    const diff = baseline ? compareReportViewsV3(baseline, report, mapping) : null;
    const policy = evaluatePolicyGatesV3(
      report,
      diff,
      failOnRules,
      scope,
      comparisons.map(axis => axis === "gpc" ? "gpc-enabled" : axis),
      typingScenario
    );
    // The regressions rule already includes the same baseline evidence check.
    if (failOnInsufficientEvidence && diff && !policy.decisions.some(d => d.rule === "regressions")) {
      policy.decisions.push(...evaluateBaselineGateV3(diff, "comparability"));
    }
    for (const note of policy.notes ?? []) err(`[new-entities] ${note}\n`);
    const violations = policyViolationsV3(policy);

    const rendered =
      format === "json"
        ? diff
          ? `${JSON.stringify({ report, diff: publicDiffV3(diff) }, null, 2)}\n`
          : serializeV3ReportForDownload(report)
        : format === "sarif"
          ? `${JSON.stringify(
              reportToSarifV3(report, diff, saveReportPath ? toSarifArtifactUri(saveReportPath) : undefined, policy),
              null,
              2
            )}\n`
          : formatReportMarkdownV3(report, diff);

    // Once a visit has finished, try both requested exports before indexing.
    // One failed destination must not discard the other copy.
    const writes: Promise<void>[] = [];
    if (saveReportPath) writes.push(writeTextFile(saveReportPath, serializeV3ReportForDownload(report)));
    if (outputPath) writes.push(writeTextFile(outputPath, rendered));
    else out(rendered);
    const failed = (await Promise.allSettled(writes)).find(result => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;

    if (indexLocally) {
      const { openLocalV3RuntimeContext, persistFreshReportV3 } = await import("../runtime/store-context");
      const ctx = await openLocalV3RuntimeContext();
      try {
        await persistFreshReportV3(ctx, report, { visibility: "public" });
      } finally {
        ctx.close();
      }
    }

    if (violations.length > 0) {
      const invalidRules = violations.filter((v) => v.kind === "invalid-rule");
      if (invalidRules.length > 0) {
        err(formatInvalidFailOnRulesStderrV3(invalidRules));
        return 1;
      }
      const confirmed = violations.filter(v => v.kind === "policy-violation").length;
      if (confirmed) {
        const gaps = violations.length - confirmed;
        const extra = gaps ? `, ${gaps} check${gaps === 1 ? "" : "s"} unevaluable` : "";
        err(`\nPolicy gate failed (${confirmed} finding${confirmed === 1 ? "" : "s"}${extra}):\n`);
      } else {
        const isBaselineUnevaluable = diff !== null && violations.some(v => v.armId === null);
        err(
          `\n${isBaselineUnevaluable ? "Baseline comparison unevaluable" : "Check unevaluable"}: insufficient evidence (${violations.length} notice${violations.length === 1 ? "" : "s"}):\n`
        );
      }
      for (const v of violations) {
        const visit = scope === "all" && v.armId ? ` [${v.armId}]` : "";
        err(`  - [${v.rule}]${visit} ${v.message}\n`);
      }
      return confirmed ? 2 : 3;
    }
    return 0;
  } catch (error) {
    err(`sbl scan failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await closeFn().catch(() => {});
  }
}

/** Local only. A repeated category is a different question from admitting a new scan. */
async function handleRepeatCommand(args: string[], out: (s: string) => void, err: (s: string) => void) {
  if (!(args.length === 3 || (args.length === 6 && args[3] === "--map-pages")) ||
      args.slice(0, 3).some(file => !file || file.startsWith("-"))) {
    err("Usage: sbl repeat <baseline.json> <first.json> <repeat.json> [--map-pages <baseline-url> <current-url>]\n");
    return 1;
  }
  try {
    const mapping = args.length === 6 ? pageMappingV3(args[4], args[5]) : undefined;
    const [before, first, repeat] = await Promise.all(args.slice(0, 3).map(loadReportJsonFile));
    const result = evaluateRepeatV3(before, first, repeat, mapping);
    out(JSON.stringify(result, null, 2) + "\n");
    return result.outcome === "policy-violation" ? 2 : result.outcome === "insufficient-evidence" ? 3 : 0;
  } catch (error) {
    err(`sbl repeat failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

async function handleDiffCommand(
  args: string[],
  out: (s: string) => void,
  err: (s: string) => void
): Promise<number> {
  const beforePath = args[0] && !args[0].startsWith("-") ? args[0] : "";
  const afterPath = args[1] && !args[1].startsWith("-") ? args[1] : "";
  if (!beforePath || !afterPath) {
    err("Usage: sbl diff <before.json> <after.json> [--format markdown|json|sarif] [--output <file>] [--fail-on-regression]\n");
    return 1;
  }

  let format: CliOutputFormatV3 = "markdown";
  let outputPath: string | null = null;
  let failOnRegression = false;
  let mapping: PageMappingV3 | undefined;

  for (let i = 2; i < args.length; i += 1) {
    const flag = args[i];
    if (missingOptionValue(args, i, ["--output", "--format", "--map-pages"], err)) return 1;
    if (flag === "--format" && args[i + 1]) {
      const val = args[++i];
      if (!isCliOutputFormatV3(val)) {
        err(invalidFormatMessageV3(val));
        return 1;
      }
      format = val;
    } else if (flag === "--output" && args[i + 1] && !args[i + 1].startsWith("-")) {
      outputPath = args[++i];
    } else if (flag === "--map-pages") {
      try {
        mapping = pageMappingV3(args[++i], args[++i]);
      } catch (error) {
        err(`${(error as Error).message}\n`);
        return 1;
      }
    } else if (flag === "--fail-on-regression") {
      failOnRegression = true;
    } else {
      err(`Unknown option: ${flag}\n`);
      return 1;
    }
  }

  if (outputPath) {
    if (await refersToSameFile(outputPath, beforePath)) {
      err(
        `Refusing to overwrite input report: --output (${outputPath}) and before report (${beforePath}) refer to the same file.\n`
      );
      return 1;
    }
    if (await refersToSameFile(outputPath, afterPath)) {
      err(
        `Refusing to overwrite input report: --output (${outputPath}) and after report (${afterPath}) refer to the same file.\n`
      );
      return 1;
    }
  }

  try {
    const [before, after] = await Promise.all([
      loadReportJsonFile(beforePath),
      loadReportJsonFile(afterPath)
    ]);
    const diff = compareReportViewsV3(before, after, mapping);
    const policy: PolicyGateEvaluationV3 | undefined = failOnRegression
      ? { scope: "lead", decisions: evaluateBaselineGateV3(diff, "regressions") }
      : undefined;
    const rendered =
      format === "json"
        ? `${JSON.stringify(publicDiffV3(diff), null, 2)}\n`
        : format === "sarif"
          ? `${JSON.stringify(diffToSarifV3(diff, toSarifArtifactUri(afterPath), policy), null, 2)}\n`
          : formatDiffMarkdownV3(diff);

    if (outputPath) {
      await writeTextFile(outputPath, rendered);
    } else {
      out(rendered);
    }

    if (policy) {
      if (policy.decisions.some(d => d.kind === "policy-violation")) {
        err(`Recorded ${diff.regressions.length} regression alert(s). A pair of visits cannot establish a cause.\n`);
        return 2;
      }
      const gap = policy.decisions.find(d => d.kind === "insufficient-evidence");
      if (gap) {
        err(`${gap.message}\n`);
        return 3;
      }
    }
    return 0;
  } catch (error) {
    err(`sbl diff failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

async function handleSummaryCommand(
  args: string[],
  out: (s: string) => void,
  err: (s: string) => void
): Promise<number> {
  const filePath = args[0] && !args[0].startsWith("-") ? args[0] : "";
  if (!filePath || args.length !== 1) {
    err("Usage: sbl summary <report.json>\n");
    return 1;
  }
  try {
    const report = await loadReportJsonFile(filePath);
    out(formatReportMarkdownV3(report));
    return 0;
  } catch (error) {
    err(`sbl summary failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

async function handleVerifyCommand(
  args: string[],
  out: (s: string) => void,
  err: (s: string) => void
): Promise<number> {
  const filePath = args[0] && !args[0].startsWith("-") ? args[0] : "";
  if (!filePath) {
    err("Usage: sbl verify <report.json> [--expected-sha256 <hex>] [--manifest <manifest.json>] [--json]\n");
    return 1;
  }
  let asJson = false;
  let expectedSha256: string | null = null;
  let manifestPath: string | null = null;
  for (let i = 1; i < args.length; i += 1) {
    const flag = args[i];
    if (missingOptionValue(args, i, ["--expected-sha256", "--manifest"], err)) return 1;
    if ((flag === "--expected-sha256" && expectedSha256 !== null) ||
        (flag === "--manifest" && manifestPath !== null)) {
      err(`Supply ${flag} only once.\n`);
      return 1;
    }
    if (flag === "--json") {
      asJson = true;
    } else if (flag === "--expected-sha256" && args[i + 1] && !args[i + 1].startsWith("-")) {
      expectedSha256 = args[++i];
    } else if (flag === "--manifest" && args[i + 1] && !args[i + 1].startsWith("-")) {
      manifestPath = args[++i];
    } else {
      err(`Unknown verify option: ${flag}\n`);
      return 1;
    }
  }

  try {
    const raw = await readEvidenceText(filePath);
    const manifestJson = manifestPath ? await readEvidenceText(manifestPath) : null;
    const result = verifyReportV3Json(raw, { expectedSha256, manifestJson });
    if (asJson) {
      out(`${JSON.stringify(result, null, 2)}\n`);
    } else if (result.historicalSchema) {
      err(result.issues[0] + "\n");
    } else if (result.ok) {
      const externalParts: string[] = [];
      if (result.digestMatched) {
        const scope = result.matchedDigestKind === "both" ? "raw bytes and canonical JSON" :
          result.matchedDigestKind === "raw" ? "raw bytes only" : "canonical JSON only";
        externalParts.push(`expected SHA-256 matched ${scope}`);
      }
      if (result.manifestMatched) externalParts.push("manifest entry matched");
      const scopeSuffix =
        externalParts.length > 0
          ? externalParts.join(" + ")
          : "internal consistency only (no external digest or publisher signature checked)";
      out(
        `OK ${terminalField(result.reportId)} (${terminalField(result.canonicalDomain)}) · canonical SHA-256 ${result.digest} · raw SHA-256 ${result.rawDigest} · ${scopeSuffix}\n`
      );
    } else {
      err(`INVALID ${terminalField(filePath)}:\n${result.issues.map((x) => `  - ${terminalField(x)}`).join("\n")}\n`);
    }
    return result.ok ? 0 : result.historicalSchema ? 1 : 2;
  } catch (error) {
    err(`sbl verify failed: ${terminalField(error instanceof Error ? error.message : error)}\n`);
    return 1;
  }
}

function handleCatalogCommand(args: string[], out: (s: string) => void, err: (s: string) => void): number {
  if (args.some(a => a.startsWith("-") && a !== "--json")) {
    err("Usage: sbl catalog [query] [--json]\n");
    return 1;
  }
  const asJson = args.includes("--json");
  const query = args.filter(a => a !== "--json").join(" ").trim().toLowerCase();
  const dir = getCatalogDirectoryV3();
  const matches = query
    ? dir.entries.filter(
        (e) =>
          e.entity.toLowerCase().includes(query) ||
          e.parentOrg.toLowerCase().includes(query) ||
          e.region.toLowerCase() === query ||
          e.category === query ||
          e.domains.some((d) => d.includes(query))
      )
    : dir.entries;

  if (asJson) {
    out(`${JSON.stringify({ stats: dir.stats, total: matches.length, entries: matches }, null, 2)}\n`);
  } else {
    out(`Site Behavior Lab v3 Entity Catalog (${matches.length}/${dir.entries.length} entities):\n`);
    for (const e of matches.slice(0, 40)) {
      out(`  ${e.entity} [${e.parentOrg}] (${e.category}, ${e.region}): ${e.domains.slice(0, 4).join(", ")}\n`);
    }
    if (matches.length > 40) {
      out(`  ... and ${matches.length - 40} more (pass --json to list all).\n`);
    }
  }
  return 0;
}

// Invalid UTF-8 and a leading BOM must never be silently rewritten before hashing.
async function readEvidenceText(filePath: string): Promise<string> {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(filePath));
}

async function loadReportJsonFile(filePath: string): Promise<ScanReportV3> {
  const raw = await readEvidenceText(filePath);
  const parsed = parseStrictJson(raw) as ScanReportV3;
  const issues = validateReportEvidenceV3(parsed);
  if (issues.length > 0) {
    throw new Error(`${filePath} is not a valid ScanReportV3: ${issues.join("; ")}`);
  }
  return parsed;
}

/** Output is installed by a sibling rename. Check every parent first so a
 * nested output cannot accidentally turn the other destination into a directory. */
async function checkOutputPaths(paths: (string | null)[]) {
  const files = paths.flatMap(name => name ? [path.resolve(name)] : []);
  for (const file of files) {
    const dir = path.dirname(file);
    await mkdir(dir, { recursive: true });
    await access(dir, constants.W_OK | constants.X_OK);
  }
  for (const file of files) {
    const current = await stat(file).catch(error => {
      if (error?.code !== "ENOENT") throw error;
      return null;
    });
    if (current && !current.isFile()) throw new Error("Choose an output file instead of a directory or device.");
  }
}

async function writeTextFile(filePath: string, content: string): Promise<void> {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  await mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.sbl-tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  const file = await open(tmpPath, "wx", 0o600);
  try {
    try {
      await file.writeFile(content, "utf8");
    } finally {
      await file.close();
    }
    await rename(tmpPath, resolved);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

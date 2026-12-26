// Rehearsals exercise the same scheduler, CLI, receipt checks and offline reader
// as the pilot. Only the short rehearsal reduces waits. Neither uses public DNS.
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual, promisify } from "node:util";
import { partyKey } from "../../lib/domain-utils";
import { SERVER_STORED_REPORT_JSON_MAX_BYTES, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES } from "../../lib/report-resource-limits";
import { validateScanReportV3, type ScanReportV3 } from "../../lib/v3/schema";
import { assertPublicHttpUrlShape } from "../../lib/url-safety";
import { auditAttemptLedger, exampleSnapshot, readPlan, readPlanTargets, siteIndex, spacingMs, type ExecutionMode, type VisitReceipt } from "./attempt-ledger";
import { auditV3Coverage, checkBaseline, parse, sha256, visitIdentity } from "../../lib/v3/measurement-coverage";

const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const writeNew = (file: string, bytes: Buffer) => writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });

async function fixtures(full: boolean) {
  let slot = 0, unexpected = 0;
  const counts = Array<number>(5).fill(0);
  const vendors = () => {
    if (!slot) return []; // Separate preflight.
    const site = siteIndex(slot, 10, "controlled"), round = (slot - 1) % 3;
    if (site === 9) return [round];
    return Array.from({ length: site === 8 ? round : site % 4 }, (_, i) => i);
  };
  let fresh = 0, dirty = 0;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (full) {
      const host = req.headers.host?.split(":")[0];
      const vendor = /^vendor-([0-2])\.localhost$/.exec(host ?? "");
      const target = "case-" + siteIndex(slot || 1, 10, "controlled") + ".localhost";
      if (req.method !== "GET") unexpected++;
      else if (host === target && req.url === "/") counts[0]++;
      else if (host === target && req.url === "/fresh") counts[1]++;
      else if (vendor && req.url === "/script.js") counts[2 + Number(vendor[1])]++;
      else unexpected++;
    }
    if (req.url === "/fresh") fresh++;
    if (req.url === "/dirty") dirty++;
    if (req.url !== "/") return res.end("");
    const vendor = full
      ? vendors().map(n => '<script src="http://vendor-' + n + '.localhost:' + port + '/script.js"></script>').join("")
      : req.headers.host?.startsWith("south.") ? '<script src="http://vendor.localhost:' + port + '/script.js"></script>' : "";
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><title>Local rehearsal</title><link rel="icon" href="data:,">
      <script>
        fetch(!document.cookie && !localStorage.length && !sessionStorage.length ? "/fresh" : "/dirty");
        document.cookie = "seen=yes"; localStorage.seen = sessionStorage.seen = "yes";
      </script>${vendor}<div style="height:3200px">Controlled page</div>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  return {
    targets: (full ? Array.from({ length: 10 }, (_, i) => "case-" + i) : ["north", "south"]).map(site => `http://${site}.localhost:${port}/`),
    reset(index: number) { slot = index; fresh = dirty = unexpected = 0; counts.fill(0); },
    received(digest: string) { return { slot, sha256: digest, counts: [...counts], unexpected }; },
    confirmed() { return fresh === 1 && dirty === 0; },
    close() { if (server.listening) server.close(); }
  };
}

async function visit(url: string, file: string, mode: ExecutionMode, fixture?: Awaited<ReturnType<typeof fixtures>>, slot = 0) {
  fixture?.reset(slot);
  const startedMs = Date.now();
  const childMode = fixture && mode !== "controlled" ? (mode === "examples" ? "examples-preflight" : "rehearsal") : mode;
  const task = promisify(execFile)(process.execPath, [
    path.join(__dirname, "acquire.js"), childMode, url, file
  ], { timeout: 210_000 });
  let result;
  try {
    result = JSON.parse((await task).stdout);
  } catch (error) {
    result = { failure: (error as { killed?: boolean }).killed ? "timeout" : "scan-failed" };
  }
  const receipt: VisitReceipt = {
    startedMs, finishedMs: Date.now(), cliPid: task.child.pid ?? null,
    browserPid: result.browserPid ?? null, profileSha256: result.profileSha256 ?? null,
    emptyProfile: result.emptyProfile === true, browserExited: result.browserExited === true,
    freshStorageSignal: fixture?.confirmed() ?? null
  };
  if (result.failure) return { receipt, failure: result.failure };
  try {
    const bytes = readFileSync(file);
    const report = parse(bytes, SERVER_STORED_REPORT_JSON_MAX_BYTES) as ScanReportV3;
    if (validateScanReportV3(report).length === 0 && /^\d{8}-[a-f0-9]{16,64}$/.test(report.reportId)) {
      return { receipt, report, bytes };
    }
  } catch {
    // The attempt still occupies its slot if the CLI did not emit a usable report.
  }
  return { receipt, failure: "scan-failed" };
}

type VisitOutcome = Pick<ScanReportV3["leadArm"], "httpStatus" | "loadOutcome">;

/** A refusal consumes one attempt. Do not contact this site again or
 * manufacture failures for the remaining planned slots. */
export async function runPlannedSlots(
  mode: ExecutionMode,
  sites: number,
  attempt: (slot: number, index: number) => Promise<VisitOutcome | undefined>
) {
  const stopped = new Set<number>();
  for (let slot = 1; slot <= sites * 3; slot++) {
    const index = siteIndex(slot, sites, mode);
    if (stopped.has(index)) {
      console.error(`Leaving slot ${slot} missing after an earlier refusal`);
      continue;
    }
    const arm = await attempt(slot, index);
    if (mode === "rehearsal" || !arm) continue;
    if ([401, 403, 429, 451].includes(arm.httpStatus ?? 0) ||
        arm.loadOutcome === "bot-wall" || arm.loadOutcome === "consent-wall") stopped.add(index);
  }
}

function audit(directory: string) {
  const read = (file: string) => readFileSync(path.join(directory, file));
  const audit = auditAttemptLedger(read("plan.json"), read("ledger.json"), read);
  console.log(JSON.stringify({ directory, ...audit }, null, 2));
  if (audit.networkEligibleSites !== audit.sites.length) process.exitCode = 1;
}

// Check the entire sample before any browser work. DNS stays with each visit.
// Historical audits and loopback rehearsals do not use today's public URL rules.
function checkPilotTargets(targets: string[]) {
  const manifest = JSON.parse(readFileSync("public/v3/manifest.json", "utf8"));
  const examples = new Set(manifest.reports.map((row: { canonicalDomain: string }) => row.canonicalDomain));
  // The live examples rotate. The sites we measured here stay development cases.
  const study: ReturnType<typeof exampleSnapshot> = JSON.parse(readFileSync("research/v3-fieldwork/examples-2026-12-17.json", "utf8"));
  const repeated = new Set(study.sites.map(site => site.domain));
  for (const target of targets) {
    const url = new URL(target);
    assertPublicHttpUrlShape(url);
    const domain = partyKey(url.hostname);
    if (repeated.has(domain)) throw new Error("Repeat visit sites are excluded from the pilot");
    if (examples.has(domain)) throw new Error("Published examples are excluded from the pilot");
  }
  // The runner compiles into scratch space. Read the inventory from the
  // checkout on each pilot command, including when a frozen plan is supplied.
  const { deriveDevelopmentExclusions, developmentDomainsOf } =
    require(path.resolve("scripts/calibration-development-exclusions-lib.mjs"));
  const excluded = new Set<string>(deriveDevelopmentExclusions({ rootDir: process.cwd() }).domains);
  for (const target of targets) {
    const names: string[] = developmentDomainsOf(target);
    if (names.some(name => excluded.has(name))) throw new Error("Development sites are excluded from the pilot");
  }
}

// Development only. The executable examples mode accepts no operator URL
// list. Bind the entire current publication and its order before preflight.
function publishedExamples() {
  const targets: string[] = [];
  const manifest = readFileSync("public/v3/manifest.json");
  const coverage = auditV3Coverage(manifest, file => {
    const bytes = readFileSync(path.join("public/v3", file));
    const report = parse(bytes, SERVER_STORED_REPORT_JSON_MAX_BYTES) as ScanReportV3;
    const url = new URL(report.targetUrl);
    assertPublicHttpUrlShape(url);
    if (partyKey(url.hostname) !== report.canonicalDomain) throw new Error("Off-site example manifest entry");
    targets.push(report.targetUrl);
    return bytes;
  });
  return { manifestSha256: coverage.manifestSha256, targets: readPlanTargets(targets, "examples") };
}

export async function runFieldwork(args: string[]) {
  const [action, input, planPathOrDigest, output] = args;
  if (action === "--audit" && args.length === 2) return audit(input);
  if (action === "--summarize-examples" && args.length === 2) {
    const read = (file: string) => readFileSync(path.join(input, file));
    const planBytes = read("plan.json");
    const plan = readPlan(planBytes);
    const frame = publishedExamples();
    if (plan.manifestSha256 !== frame.manifestSha256 || !isDeepStrictEqual(plan.targets, frame.targets)) {
      throw new Error("Published example manifest mismatch");
    }
    process.stdout.write(json(exampleSnapshot(planBytes, read("ledger.json"), read)));
    return;
  }
  const preparePilot = action === "--prepare" && args.length === 3;
  const prepareExamples = action === "--prepare-examples" && args.length === 2;
  const pilot = action === "--permitted-pilot" && args.length === 4;
  const repeat = action === "--repeat-examples" && args.length === 4;
  const full = action === "--rehearse-pilot" && args.length === 2;
  if (!full && !preparePilot && !prepareExamples && !pilot && !repeat && args.length &&
      !(action === "--rehearse" && args.length === 2)) {
    throw new Error("Usage: v3-fieldwork.mjs [--rehearse DIR | --rehearse-pilot DIR | --audit DIR | --prepare TARGETS PLAN | --permitted-pilot PLAN SHA256 DIR | --prepare-examples PLAN | --repeat-examples PLAN SHA256 DIR | --summarize-examples DIR]");
  }
  const mode: ExecutionMode = full ? "controlled" : prepareExamples || repeat ? "examples" : preparePilot || pilot ? "pilot" : "rehearsal";
  const supplied = pilot || repeat ? readFileSync(input) : null;
  if (supplied && sha256(supplied) !== planPathOrDigest) throw new Error("Frozen plan digest mismatch");
  const frozen = supplied && readPlan(supplied);
  if (frozen && frozen.mode !== mode) throw new Error("Unexpected fieldwork plan mode");
  const examples = mode === "examples" ? publishedExamples() : null;
  if (examples && frozen && (examples.manifestSha256 !== frozen.manifestSha256 ||
      !isDeepStrictEqual(examples.targets, frozen.targets))) throw new Error("Published example manifest mismatch");
  const plannedTargets = preparePilot
    ? readPlanTargets(parse(readFileSync(input), STATIC_REPORT_MANIFEST_JSON_MAX_BYTES), "pilot")
    : examples?.targets ?? frozen?.targets;
  if (mode === "pilot" && plannedTargets) checkPilotTargets(plannedTargets);
  const git = (...argv: string[]) => execFileSync("git", argv, { encoding: "utf8" }).trim();
  if (mode !== "rehearsal" && git("status", "--porcelain")) throw new Error("Prepare and run fieldwork from a clean commit");
  const commit = (mode === "rehearsal" && process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT) || git("rev-parse", "HEAD");
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Expected a full source revision");
  process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT = commit;

  const local = mode === "rehearsal" || full;
  const fixture = await fixtures(full);
  try {
    // Determine the CLI identity before locking the plan or contacting a target.
    // This separate local check is never used as one of the planned attempts.
    const probe = await visit(fixture.targets[0], path.join(__dirname, "preflight.json"), mode, fixture);
    if (!probe.report || !probe.receipt.emptyProfile || !probe.receipt.browserExited || !probe.receipt.freshStorageSignal) {
      throw new Error("Local CLI isolation check failed");
    }
    checkBaseline(probe.report, "cli");
    const identity = visitIdentity(probe.report);
    if (frozen && frozen.producerAndConditionsSha256 !== identity) throw new Error("CLI identity differs from the frozen plan");
    const targets = plannedTargets ?? fixture.targets;
    const bytes = supplied ?? json({ mode, minimumSpacingMs: spacingMs[mode], targets,
      ...(examples && { manifestSha256: examples.manifestSha256 }), producerAndConditionsSha256: identity });
    const plan = frozen ?? readPlan(bytes);
    const planSha256 = sha256(bytes);
    if (preparePilot || prepareExamples) {
      writeNew(prepareExamples ? input : planPathOrDigest, bytes);
      console.log(JSON.stringify({ planSha256, conditions: probe.report.leadArm.conditions, provenance: probe.report.provenance }));
      return;
    }

    if (!local) fixture.close();
    const requested = local ? input : output;
    const directory = requested ? path.resolve(requested) : mkdtempSync(path.join(tmpdir(), "sbl-rehearsal-"));
    if (requested) mkdirSync(directory, { mode: 0o700 });
    mkdirSync(path.join(directory, "reports"));
    writeNew(path.join(directory, "plan.json"), bytes);
    const attempts: unknown[] = [];
    const persist = () => {
      const pending = path.join(directory, "ledger.tmp");
      writeNew(pending, json({ planSha256, attempts }));
      renameSync(pending, path.join(directory, "ledger.json"));
    };
    persist();
    console.error(`${mode}: ${directory}`);
    const finished = new Map<number, number>();
    await runPlannedSlots(mode, plan.targets.length, async (slot, index) => {
      const key = mode === "examples" ? index : 0;
      const earliest = (finished.get(key) ?? 0) + spacingMs[mode];
      while (Date.now() < earliest) await sleep(earliest - Date.now() + 1);
      const file = path.join(__dirname, "slot-" + slot + ".json");
      const result = await visit(plan.targets[index], file, mode, local ? fixture : undefined, slot);
      const { receipt, report } = result;
      finished.set(key, receipt.finishedMs);
      if (report) {
        const reportId = report.reportId;
        writeNew(path.join(directory, "reports", reportId + ".json"), result.bytes);
        const digest = sha256(result.bytes);
        if (full) writeNew(path.join(directory, "receiver-" + slot + ".json"), json(fixture.received(digest)));
        attempts.push({ slot, receipt, reportId, sha256: digest });
      } else {
        attempts.push({ slot, receipt, failure: result.failure });
      }
      persist();
      console.error(`Recorded slot ${slot} of ${plan.targets.length * 3}`);
      return report?.leadArm;
    });
    audit(directory);
  } finally {
    fixture.close();
  }
}

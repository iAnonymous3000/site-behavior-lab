// Rehearsals exercise the same scheduler, CLI, receipt checks and offline reader
// as the pilot. The loopback fixtures use shorter waits and skip public DNS.
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { partyKey } from "../../lib/domain-utils";
import { SERVER_STORED_REPORT_JSON_MAX_BYTES, STATIC_REPORT_MANIFEST_JSON_MAX_BYTES } from "../../lib/report-resource-limits";
import { validateScanReportV3, type ScanReportV3 } from "../../lib/v3/schema";
import { assertPublicHttpUrlShape } from "../../lib/url-safety";
import { auditAttemptLedger, readPlan, readPlanTargets, spacingMs, type ExecutionMode, type VisitReceipt } from "./attempt-ledger";
import { checkBaseline, parse, sha256, visitIdentity } from "../../lib/v3/measurement-coverage";

const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + "\n");
const writeNew = (file: string, bytes: Buffer) => writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });

async function fixtures() {
  let fresh = 0, dirty = 0;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.url === "/fresh") fresh++;
    if (req.url === "/dirty") dirty++;
    if (req.url !== "/") return res.end("");
    const vendor = req.headers.host?.startsWith("south.") ? '<script src="http://vendor.localhost:' + port + '/script.js"></script>' : "";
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
    targets: ["north", "south"].map(site => `http://${site}.localhost:${port}/`),
    reset() { fresh = dirty = 0; },
    confirmed() { return fresh === 1 && dirty === 0; },
    close() { if (server.listening) server.close(); }
  };
}

async function visit(url: string, file: string, fixture?: Awaited<ReturnType<typeof fixtures>>) {
  fixture?.reset();
  const startedMs = Date.now();
  const task = promisify(execFile)(process.execPath, [
    path.join(__dirname, "acquire.js"), fixture ? "rehearsal" : "pilot", url, file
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
  for (const target of targets) {
    const url = new URL(target);
    assertPublicHttpUrlShape(url);
    if (examples.has(partyKey(url.hostname))) throw new Error("Published examples are excluded from the pilot");
  }
}

export async function runFieldwork(args: string[]) {
  const [action, input, planPathOrDigest, output] = args;
  if (action === "--audit" && args.length === 2) return audit(input);
  const prepare = action === "--prepare" && args.length === 3;
  const pilot = action === "--permitted-pilot" && args.length === 4;
  if (!prepare && !pilot && args.length && !(action === "--rehearse" && args.length === 2)) {
    throw new Error("Usage: v3-fieldwork.mjs [--rehearse DIR | --audit DIR | --prepare TARGETS PLAN | --permitted-pilot PLAN SHA256 DIR]");
  }
  const mode: ExecutionMode = prepare || pilot ? "pilot" : "rehearsal";
  const supplied = pilot ? readFileSync(input) : null;
  if (supplied && sha256(supplied) !== planPathOrDigest) throw new Error("Frozen plan digest mismatch");
  const frozen = supplied && readPlan(supplied);
  if (frozen && frozen.mode !== "pilot") throw new Error("Expected a pilot plan");
  const pilotTargets = prepare
    ? readPlanTargets(parse(readFileSync(input), STATIC_REPORT_MANIFEST_JSON_MAX_BYTES), "pilot")
    : frozen?.targets;
  if (pilotTargets) checkPilotTargets(pilotTargets);
  const git = (...argv: string[]) => execFileSync("git", argv, { encoding: "utf8" }).trim();
  if (mode === "pilot" && git("status", "--porcelain")) throw new Error("Prepare and run the pilot from a clean commit");
  const commit = (mode === "rehearsal" && process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT) || git("rev-parse", "HEAD");
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Expected a full source revision");
  process.env.SITE_BEHAVIOR_LAB_BUILD_COMMIT = commit;

  const fixture = await fixtures();
  try {
    // Determine the CLI identity before locking the plan or contacting a target.
    // This separate local check is never used as one of the planned attempts.
    const probe = await visit(fixture.targets[0], path.join(__dirname, "preflight.json"), fixture);
    if (!probe.report || !probe.receipt.emptyProfile || !probe.receipt.browserExited || !probe.receipt.freshStorageSignal) {
      throw new Error("Local CLI isolation check failed");
    }
    checkBaseline(probe.report, "cli");
    const identity = visitIdentity(probe.report);
    if (frozen && frozen.producerAndConditionsSha256 !== identity) throw new Error("CLI identity differs from the frozen plan");
    const targets = pilotTargets ?? fixture.targets;
    const bytes = supplied ?? json({ mode, minimumSpacingMs: spacingMs[mode], targets, producerAndConditionsSha256: identity });
    const plan = frozen ?? readPlan(bytes);
    const planSha256 = sha256(bytes);
    if (prepare) {
      writeNew(planPathOrDigest, bytes);
      console.log(JSON.stringify({ planSha256, conditions: probe.report.leadArm.conditions, provenance: probe.report.provenance }));
      return;
    }

    if (pilot) fixture.close();
    const requested = pilot ? output : input;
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
    for (const url of plan.targets) {
      for (let i = 0; i < 3; i++) {
        const slot = attempts.length + 1;
        if (slot > 1) await sleep(spacingMs[mode] + 1);
        const file = path.join(__dirname, "slot-" + slot + ".json");
        const result = await visit(url, file, mode === "rehearsal" ? fixture : undefined);
        const { receipt, report } = result;
        if (report) {
          const reportId = report.reportId;
          writeNew(path.join(directory, "reports", reportId + ".json"), result.bytes);
          attempts.push({ slot, receipt, reportId, sha256: sha256(result.bytes) });
        } else {
          attempts.push({ slot, receipt, failure: result.failure });
        }
        persist();
        console.error(`Recorded slot ${slot} of ${plan.targets.length * 3}`);
      }
    }
    audit(directory);
  } finally {
    fixture.close();
  }
}

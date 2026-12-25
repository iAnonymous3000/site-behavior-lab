#!/usr/bin/env node

import { open, readFile, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CANARY_CONFIRMATION,
  CANARY_ORIGIN,
  COMMITTED_PANEL_DIRECTORY,
  assertCurrentPanelCommitted,
  assertPanel,
  assertPanelCatalogMembership,
  assertQualificationPanel,
  assertQualificationPanelCatalogMembership,
  compareReceipts,
  formatQualificationVerdict,
  judgeQualification,
  panelDigest,
  qualificationReceiptPath,
  readCanaryReceipt,
  readCommittedPanels,
  replayNotice,
  requireAccessToken,
  requireCanaryOrigin,
  requireCommitSha,
  selectComparisonPanel,
  V3_RECEIPT_KIND
} from "./toolchain-canary-lib.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const panelPath = path.join(root, "scripts", "fixtures", "toolchain-canary-panel.json");
const committedPanelDirectory = path.join(root, ...COMMITTED_PANEL_DIRECTORY.split("/"));
const qualificationPanelPath = path.join(root, "scripts", "fixtures", "toolchain-canary-qualification-panel.json");
// A replay starts every line it prints with REPLAY, and its result line says
// once more what it is, so no line of a replay can be quoted as a line of a
// release comparison.
const REPLAY_MARK = "REPLAY ";
const REPLAY_TAIL = "This is a replay on the panel named in the REPLAY line, not a release comparison.";
const COMPARE_FLAGS = new Set(["baseline", "candidate"]);
await main().catch((error) => fail(error instanceof Error ? error.message : "Toolchain canary failed."));

async function main() {
  const [command, ...argv] = process.argv.slice(2);
  if (command === "capture-v3") {
    return capture(parseFlags(argv, new Set(["expected-build", "out", "confirm", "order", "base-url"])));
  }
  if (command === "compare-v3") return compareOn(parseFlags(argv, COMPARE_FLAGS), false, "", true);
  if (command === "compare") return compareOn(parseFlags(argv, COMPARE_FLAGS), false, "");
  if (command === "replay") return replay(argv);
  if (command === "verdict") return verdict(parseFlags(argv, new Set(["receipt", "panel-out"])));
  throw new Error(`Usage: toolchain-canary.mjs capture-v3 --expected-build <sha> --out <file> --confirm ${CANARY_CONFIRMATION} --order forward|reverse | compare-v3 --baseline <file> --candidate <file> | replay --baseline <file> --candidate <file> | compare --baseline <v2-file> --candidate <v2-file> | verdict [--receipt <file>] [--panel-out <file>]`);
}

// A comparison capture is whole or it is nothing. Its receipt file is opened,
// create-only, before the first request, so a path that cannot be written is
// found out before a scan is spent. It is empty until the one write at the
// end, and a capture that fails takes it away. A capture that is stopped from
// outside cannot: it leaves the empty file, which is no receipt and which the
// operator removes.
async function capture(flags) {
  requireCanaryOrigin(flags.get("base-url") ?? CANARY_ORIGIN);
  const expectedBuild = requireCommitSha(required(flags, "expected-build"));
  if (required(flags, "confirm") !== CANARY_CONFIRMATION) throw new Error(`--confirm must be exactly ${CANARY_CONFIRMATION}.`);
  const order = required(flags, "order");
  if (order !== "forward" && order !== "reverse") throw new Error("--order must be forward or reverse.");
  const token = requireAccessToken(process.env.TOOLCHAIN_CANARY_ACCESS_TOKEN);
  const target = await realTarget(required(flags, "out"), "receipt");
  if (isInside(await publicDirectory(), target.real)) throw new Error("Canary receipts must never be written under public/.");
  const { current } = await loadPanels();
  const panel = current.panel;
  const { captureV3 } = await import("./toolchain-canary-v3.mjs");
  const handle = await openCreateOnly(target, "receipt", 0o600);
  try {
    const receipt = await captureV3({ token, expectedBuild, order, panel });
    const text = `${JSON.stringify(receipt, null, 2)}\n`;
    if (text.includes(token)) throw new Error("Refusing to retain an echoed staging credential.");
    await writeOnce(handle, text);
  } catch (error) {
    await handle.close();
    await rm(target.real, { force: true });
    throw error;
  }
  await handle.close();
  console.log(`PASS wrote create-only local receipt ${target.given}`);
}

// Only compare-v3 qualifies a fresh capture. Both comparison commands
// require the current panel. The replay command reads two receipts
// against the committed panel they both carry. It
// prints which panel that is before anything else and marks every line it
// prints, a refusal included, so its output cannot pass for a release
// comparison. Its options are read inside the marked path too, so a replay
// that is refused for an option says so on a marked line.
async function replay(argv) {
  try {
    await compareOn(parseFlags(argv, COMPARE_FLAGS), true, REPLAY_MARK);
  } catch (error) {
    console.error(`${REPLAY_MARK}FAIL ${error instanceof Error ? error.message : "Toolchain canary failed."}`);
    process.exitCode = 1;
  }
}

async function compareOn(flags, replay, mark, v3 = false) {
  const out = (line) => console.log(`${mark}${line}`);
  const err = (line) => console.error(`${mark}${line}`);
  const { current, committed } = await loadPanels();
  const baseline = await readCanaryReceipt(required(flags, "baseline"));
  const candidate = await readCanaryReceipt(required(flags, "candidate"));
  if (replay) {
    v3 = baseline?.kind === V3_RECEIPT_KIND;
    if (v3 !== (candidate?.kind === V3_RECEIPT_KIND)) throw new Error("Replay needs two receipts of the same generation.");
  }
  const selection = selectComparisonPanel({ replay, baseline, candidate, current, committed, v3 });

  if (replay) console.log(replayNotice(selection, current, v3));
  const result = v3
    ? (await import("./toolchain-canary-v3.mjs")).compareV3(baseline, candidate, selection.panel)
    : compareReceipts(baseline, candidate, selection.panel, selection.digest);
  const builds = `${result.baselineBuild} -> ${result.candidateBuild}`;
  // A comparison that reaches the medians names its rule first, so a verdict
  // on a median cannot be read as a result of the earlier rule, whose output
  // has no RULE line. A refusal above judged no median and prints none.
  out(`RULE ${result.rule}`);
  for (const row of result.results) {
    // A failure on separated ranges says what was seen, because it can stand
    // beside spreads that would otherwise make the metric inconclusive.
    if (row.outcome === "fail") err(`FAIL ${row.caseId}.${row.metric}: median ${row.baseline} -> ${row.candidate}; delta ${row.delta} > ${row.allowed}${row.separated ? `; every run of one build differs from every run of the other by more than the tolerance (the nearest two by ${row.separation}): baseline runs ${row.baselineValues.join(", ")}, candidate runs ${row.candidateValues.join(", ")}` : ""}`);
  }
  const inconclusive = result.results.filter((row) => row.outcome === "inconclusive");
  for (const row of inconclusive) {
    err(`INCONCLUSIVE ${row.caseId}.${row.metric}: baseline runs ${row.baselineValues.join(", ")} (spread ${row.baselineSpread}), candidate runs ${row.candidateValues.join(", ")} (spread ${row.candidateSpread}), tolerance ${row.allowed}; the page varied within one build by more than the tolerance, so medians ${row.baseline} -> ${row.candidate} say nothing about the toolchain for this metric`);
  }
  for (const row of result.excluded) {
    out(`LEFT OUT ${row.caseId}.${row.metric}: every run of both builds records ${row.family} capture loss`);
  }
  for (const row of result.noted) {
    out(`NOTED ${row.caseId}: ${row.signature} capture loss on ${row.baselineRuns} of ${row.baselineTotal} baseline and ${row.candidateRuns} of ${row.candidateTotal} candidate runs; recorded, not compared: its family feeds no canary metric`);
  }
  if (result.outcome === "fail") {
    if (!replay) throw new Error("Toolchain canary metric tolerances failed.");
    err(`FAIL ${builds}: ${result.results.filter((row) => row.outcome === "fail").length} of ${result.results.length} compared fixed-panel medians failed. ${REPLAY_TAIL}`);
    process.exitCode = 1;
    return;
  }
  if (result.outcome === "inconclusive") {
    // Exit 2 keeps this apart from a pass (0) and from a failure (1): nothing
    // failed, and the named metrics are no evidence for the toolchain or
    // against it, so a caller that reads only the status cannot take it for
    // either.
    err(`INCONCLUSIVE ${builds}: not a pass. No compared fixed-panel median failed, but for ${inconclusive.length} of ${result.results.length} the page varied within one build by more than the tolerance, so the comparison says nothing about the toolchain for ${inconclusive.map((row) => `${row.caseId}.${row.metric}`).join(", ")}. ${replay ? REPLAY_TAIL : "The release decision has to record each inconclusive metric by name with its values above."}`);
    process.exitCode = 2;
    return;
  }
  out(`PASS ${builds}: all ${result.results.length} compared fixed-panel medians are within tolerance${result.excluded.length ? `; ${result.excluded.length} left out for shared capture loss` : ""}${result.noted.length ? `; ${result.noted.length} capture-loss signature${result.noted.length === 1 ? "" : "s"} noted and not compared` : ""}.${replay ? ` ${REPLAY_TAIL}` : ""}`);
}

// The verdict of the committed qualification rule on one qualification
// receipt: the committed one unless --receipt names another file. It exits 0
// whenever it reaches a verdict, whether or not the panel changes, and 1 when
// it refuses the receipt. It reads the committed panel the receipt names, not
// the current one, so it gives the same verdict after the next panel is
// current.
async function verdict(flags) {
  const { committed } = await loadPanels();
  const qualification = await loadQualificationPanel();
  const place = qualificationReceiptPath(qualification.panel);
  const receiptFile = flags.has("receipt") ? path.resolve(flags.get("receipt")) : path.join(root, ...place.split("/"));
  let text;
  try {
    text = await readFile(receiptFile, "utf8");
  } catch {
    throw new Error(`There is no qualification receipt to read at ${flags.has("receipt") ? receiptFile : place}.`);
  }
  // The capture creates its receipt empty and writes it first before its
  // first scan is submitted, so an empty receipt is one that nothing was
  // submitted for.
  if (text === "") throw new Error(`The qualification receipt at ${flags.has("receipt") ? receiptFile : place} is empty. The capture was stopped before its first scan was submitted, so it has not been used: remove the empty file.`);
  let receipt;
  try {
    receipt = JSON.parse(text);
  } catch {
    throw new Error(`The qualification receipt at ${flags.has("receipt") ? receiptFile : place} is not JSON. If it is the committed receipt, do not repair it by hand: ask the owner.`);
  }
  const result = judgeQualification(receipt, { qualificationPanel: qualification.panel, committedPanels: committed });
  const lines = formatQualificationVerdict(result);
  if (!flags.has("panel-out")) {
    for (const line of lines) console.log(line);
    return;
  }
  if (result.panel === null) {
    for (const line of lines) console.log(line);
    console.log(`NOT WRITTEN ${path.resolve(flags.get("panel-out"))}: the panel does not change`);
    return;
  }
  // The next panel is written once, to a file that did not exist: the open
  // itself refuses a file that is there, so nothing is printed over a
  // refusal and nothing committed is overwritten.
  const target = await realTarget(flags.get("panel-out"), "panel file");
  if (isInside(await publicDirectory(), target.real)) throw new Error("A panel file must never be written under public/.");
  const handle = await openCreateOnly(target, "panel file", 0o644);
  try {
    await writeOnce(handle, result.panelText);
  } catch (error) {
    await handle.close();
    await rm(target.real, { force: true });
    throw error;
  }
  await handle.close();
  for (const line of lines) console.log(line);
  console.log(`WROTE ${target.given}`);
}

async function readCatalogs(cases) {
  const catalogs = {};
  for (const source of new Set(cases.map((entry) => entry.catalog))) catalogs[source] = JSON.parse(await readFile(path.join(root, source), "utf8"));
  return catalogs;
}

// The current panel, pinned in its catalogs, and every committed panel. Every
// command needs the current panel to be one of the committed ones: a receipt
// captured on a panel that is not kept there could not be replayed once the
// current panel file changes.
async function loadPanels() {
  const panel = assertPanel(JSON.parse(await readFile(panelPath, "utf8")));
  assertPanelCatalogMembership(panel, await readCatalogs(panel.cases));
  const current = { panel, digest: panelDigest(panel) };
  const files = [];
  for (const name of (await readdir(committedPanelDirectory)).sort()) files.push({ name, text: await readFile(path.join(committedPanelDirectory, name), "utf8") });
  const committed = readCommittedPanels(files);
  assertCurrentPanelCommitted(current, committed);
  return { current, committed };
}

async function loadQualificationPanel() {
  const panel = assertQualificationPanel(JSON.parse(await readFile(qualificationPanelPath, "utf8")));
  assertQualificationPanelCatalogMembership(panel, await readCatalogs(panel.cases));
  return { panel, digest: panelDigest(panel) };
}

function parseFlags(argv, allowed) {
  const flags = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]?.startsWith("--") ? argv[index].slice(2) : "";
    const value = argv[index + 1];
    if (!allowed.has(name) || !value || value.startsWith("--") || flags.has(name)) throw new Error(`Invalid or duplicate option ${argv[index] ?? ""}.`);
    flags.set(name, value);
  }
  return flags;
}
function required(flags, name) { const value = flags.get(name); if (!value) throw new Error(`Missing --${name}.`); return value; }
function isInside(directory, target) { const relative = path.relative(directory, target); return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative)); }

// Where a file the command is about to create really is: its directory with
// every symbolic link resolved, so a path that reaches public/ through a link,
// or through another name for the same directory, is judged as the place it
// is. A directory that does not exist is refused here, before anything is
// spent on a capture that could not be written.
async function realTarget(file, what) {
  const given = path.resolve(file);
  let directory;
  try {
    directory = await realpath(path.dirname(given));
  } catch {
    throw new Error(`The directory for the ${what} does not exist: ${path.dirname(given)}.`);
  }
  return { given, real: path.join(directory, path.basename(given)) };
}

async function publicDirectory() { return realpath(path.join(root, "public")); }

// The file is created by this open or not at all: an existing file, a
// dangling link included, is refused by the open itself, with no window
// between a check and the write.
async function openCreateOnly(target, what, mode) {
  try {
    return await open(target.real, "wx", mode);
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error(`Refusing to overwrite existing ${what} ${target.given}.`);
    throw new Error(`Cannot create the ${what} ${target.given} (${error?.code ?? "unknown error"}).`);
  }
}

// The one write of a file this command created empty: the whole text, however
// many writes that takes, and flushed.
async function writeOnce(handle, text) {
  await handle.writeFile(text, "utf8");
  await handle.sync();
}

function fail(message) { console.error(`FAIL ${message}`); process.exitCode = 1; }

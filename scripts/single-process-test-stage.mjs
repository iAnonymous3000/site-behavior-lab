#!/usr/bin/env node

// Runs a test stage's compiled files in a single `node --test --test-isolation=none`
// process (sharing module state by design, e.g. the corpus-overview suite that runs
// alongside the parallel unit lane) while failing closed when the shell passed an
// unexpanded glob or any named file is missing, when a file executes zero tests, or
// when the process exits 0 before delivering its final test:summary.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { TEST_BOUND_FLAGS } from "./unit-test-lanes.mjs";

const GLOB_META = /[*?[]/;

function canonicalPath(file) {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

// Under `--test-isolation=none`, node --test emits per-test events carrying
// `data.file` and a single cumulative `test:summary` with `data.file === undefined`.
// Empty suites, skips, todos and expected failures can all produce test:pass. Require an
// actual passing test in each file, even if other files ran hundreds.
export default async function* singleProcessSummaryReporter(source) {
  const testedFiles = new Set();
  let failures = 0;
  for await (const event of source) {
    // A file-level after hook can fail without changing counts.failed or
    // the child exit status under --test-isolation=none.
    if (event.type === "test:fail" && event.data?.todo === undefined) failures++;
    if (
      event.type === "test:pass" &&
      event.data?.details?.type === "test" &&
      event.data.skip === undefined &&
      event.data.todo === undefined &&
      (event.data.expectFailure === undefined || event.data.expectFailure === false) &&
      typeof event.data.file === "string"
    ) {
      testedFiles.add(event.data.file);
    }
    if (event.type === "test:summary" && event.data?.file === undefined) {
      yield `${JSON.stringify({
        files: [...testedFiles],
        failures,
        counts: event.data.counts
      })}\n`;
    }
  }
}

export function validateSingleProcessFiles(label, files, root = process.cwd()) {
  if (label === undefined || files.length === 0 || /\.m?js$/.test(label)) {
    return {
      ok: false,
      error: "Usage: single-process-test-stage.mjs <stage label> <test suites...>"
    };
  }
  const missing = [];
  for (const file of files) {
    if (GLOB_META.test(file) || !existsSync(path.resolve(root, file))) {
      missing.push(file);
    }
  }
  if (missing.length > 0) {
    return {
      ok: false,
      error:
        `${label}: missing compiled test ${missing.length === 1 ? "file" : "files"} ` +
        `(${missing.join(", ")}). Compile first with \`node node_modules/typescript/bin/tsc -p tsconfig.test.json\`.`
    };
  }
  return { ok: true };
}

export async function runSingleProcessStage(label, files, root = process.cwd()) {
  const checked = validateSingleProcessFiles(label, files, root);
  if (!checked.ok) {
    console.error(checked.error);
    return { ok: false, code: 1 };
  }

  const scratch = mkdtempSync(path.join(os.tmpdir(), "sbl-single-stage-"));
  const summaryLog = path.join(scratch, "summary.jsonl");
  const args = [
    "--test",
    "--test-isolation=none",
    ...TEST_BOUND_FLAGS,
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    `--test-reporter=${import.meta.url}`,
    `--test-reporter-destination=${summaryLog}`,
    ...files
  ];

  let child;
  const forward = (signal) => {
    child?.kill(signal);
  };
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);

  try {
    const outcome = await new Promise((resolve) => {
      child = spawn(process.execPath, args, { cwd: root, stdio: "inherit" });
      child.on("error", (error) => resolve({ code: 1, signal: null, error }));
      child.on("close", (code, signal) => resolve({ code, signal, error: null }));
    });
    if (outcome.error) {
      console.error(`${label}: failed to launch node --test: ${outcome.error.message}`);
      return { ok: false, code: 1 };
    }
    if (outcome.signal) {
      console.error(`${label}: killed by ${outcome.signal}`);
      return { ok: false, code: 1 };
    }
    if (outcome.code !== 0) {
      console.error(`${label}: failed with exit code ${outcome.code}`);
      return { ok: false, code: outcome.code };
    }
    const raw = existsSync(summaryLog) ? readFileSync(summaryLog, "utf8").trim() : "";
    if (!raw) {
      console.error(`${label}: exited 0 without delivering a final test summary`);
      return { ok: false, code: 1 };
    }
    const lastLine = raw.split("\n").filter(Boolean).at(-1);
    const summary = JSON.parse(lastLine);
    const seen = new Set((summary.files ?? []).map((file) => canonicalPath(file)));
    const untested = files.filter((file) => !seen.has(canonicalPath(path.resolve(root, file))));
    if (untested.length > 0) {
      console.error(`${label}: ran zero tests in ${untested.join(", ")}`);
      return { ok: false, code: 1 };
    }
    const passed = Number(summary.counts?.passed ?? 0);
    const failed = Number(summary.counts?.failed ?? 0);
    if (passed === 0 || failed > 0 || summary.failures !== 0) {
      console.error(`${label}: unexpected test summary counts (passed=${passed}, failed=${failed}, failure events=${summary.failures})`);
      return { ok: false, code: 1 };
    }
    console.log(`${label} (${files.length} ${files.length === 1 ? "file" : "files"}, single process) passed.`);
    return { ok: true, code: 0 };
  } finally {
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [label, ...files] = process.argv.slice(2);
  const result = await runSingleProcessStage(label, files);
  process.exitCode = result.ok ? 0 : 1;
}

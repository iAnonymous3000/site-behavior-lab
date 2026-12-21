#!/usr/bin/env node

// Runs TLC on specs/turnstile-probe-cache/TurnstileProbeCache.tla, one property at a time, in
// each form the cache has had and one seeded fault, and holds every answer to the table below.
// The past forms must break exactly the properties their fixing commits name, and the current
// form must keep every property. Any other answer fails this script. It needs Java and the
// jar specs/tla-tools.json pins, so no CI stage runs it; lib/turnstile-probe-cache-walk.test.ts
// holds the real code to the same properties in the unit tests.
//
// Usage: node scripts/tla-turnstile-probe-cache.mjs --jar <tla2tools.jar> [--java <java>] [--workers <n>]

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, option, pinnedTools, runTlc } from "./tla-tools-lib.mjs";

const SPEC_DIR = join(ROOT, "specs", "turnstile-probe-cache");
const PROPERTIES = ["OwnIO", "NoInventedAnswer", "BoundedAge", "Latest", "CounterTrue", "CapStep"];

/** [form, whether a cancelled request's finally runs, the properties TLC must find broken, why]. */
const EXPECTED = [
  ["current", true, [], "ordered responses and expiring reservations"],
  ["capped", true, ["NoInventedAnswer", "BoundedAge", "Latest"], "fb617874, fixed by 844eddf9: a cold isolate's third caller read an unavailable no probe returned; an overflow caller read an answer however old"],
  ["pending", true, ["OwnIO", "BoundedAge"], "3b093595, fixed by 974626e0: a request awaited another request's probe; an unavailable stood for the whole minute"],
  ["uncapped", true, ["CapStep"], "seeded fault: the current form without its cap"],
  ["late", false, ["Latest", "CounterTrue"], "844eddf9 with an abandoned request"],
  ["current", false, [], "reservation expiry when finally never runs"]
];

const { jar, java } = pinnedTools();
const workers = Number(option("--workers") ?? "2");
const base = readFileSync(join(SPEC_DIR, "current.cfg"), "utf8");
const scratch = mkdtempSync(join(tmpdir(), "tla-turnstile-probe-cache-"));
const failures = [];
try {
  for (const [form, finallyRuns, broken, why] of EXPECTED) {
    for (const property of PROPERTIES) {
      const config = base
        .replace('Version = "current"', `Version = "${form}"`)
        .replace("CancelRunsFinally = TRUE", `CancelRunsFinally = ${finallyRuns ? "TRUE" : "FALSE"}`)
        .replace(/INVARIANTS[\s\S]*$/, `INVARIANTS\n  TypeOK\n  ${property}\n`);
      const name = `${form}-${finallyRuns ? "finally" : "no-finally"}-${property}`;
      const summary = await runTlc({ java, jar, scratch, specDir: SPEC_DIR, module: "TurnstileProbeCache", name, config, workers });
      const expected = broken.includes(property) ? property : null;
      const ok = summary.violated === expected && (expected !== null || summary.clean);
      console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${summary.violated ? `${summary.violated} violated` : `holds over ${summary.distinct} distinct states, depth ${summary.depth}`} (${why})`);
      if (!ok) failures.push(name);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
if (failures.length > 0) {
  console.error(`${failures.length} answers differ from the table: ${failures.join(", ")}`);
  process.exit(1);
}
console.log(`All ${EXPECTED.length * PROPERTIES.length} answers match the table.`);

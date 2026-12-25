#!/usr/bin/env node

import { stagingTeardownDryRunPlan } from "./staging-teardown-evidence-lib.mjs";
import { serializeCanonicalEvidence } from "./operator-evidence-common.mjs";

if (process.argv.length === 3 && process.argv[2] === "--dry-run") {
  process.stdout.write(serializeCanonicalEvidence({
    destructive: false,
    operations: stagingTeardownDryRunPlan()
  }));
} else {
  console.error("Use --dry-run for a preview. Only staging-teardown-evidence.yml captures a teardown.");
  process.exitCode = 1;
}

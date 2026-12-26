import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { auditV3Coverage } from "@/lib/v3/measurement-coverage";
import type { controlledPairs } from "../../research/v3-fieldwork/controlled-pairs";

export function publishedCoverage() {
  const read = (file: string) => readFileSync(path.join(process.cwd(), "public", "v3", file));
  return auditV3Coverage(read("manifest.json"), read);
}

// Recorded runs, never a claim that the latest build has repeated them.
function retained<T>(file: string, expected: string) {
  const bytes = readFileSync(path.join(process.cwd(), "research/v3-fieldwork", file));
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== expected) throw new Error("Controlled comparison file changed");
  const run: T = JSON.parse(bytes.toString("utf8"));
  return { ...run, fileSha256: digest };
}

export function controlledSample() {
  return retained<Awaited<ReturnType<typeof controlledPairs>> & { fixtureSha256: Record<string, string> }>(
    "controlled-pairs-2026-12-26.json", "376103ec664c63bdd6e8ec77b88abf7b7d5f4247d76384e415f08f42ebea63b5"
  );
}

export function onlineSample() {
  return retained<typeof import("../../research/v3-fieldwork/controlled-online-2026-12-26.json")>(
    "controlled-online-2026-12-26.json", "a624f8303b6b53e39ecb6f34a8e0c36213d11cc9543a6659592b4c4b80efe171"
  );
}

export function previousOnlineSample() {
  return retained<typeof import("../../research/v3-fieldwork/controlled-online-2026-12-25.json")>(
    "controlled-online-2026-12-25.json", "f2443399c00d6d13865463daefddf259ea715cf9af1c9f31b90a334ad59eb19e"
  );
}

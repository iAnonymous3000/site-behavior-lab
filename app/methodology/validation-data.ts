import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { siteUrl } from "@/lib/site-url";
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

// Include only the file references. Neither study is fetched or sent to
// the browser when someone opens the methodology page.
export function receiverReplay() {
  const source = "https://github.com/iAnonymous3000/site-behavior-lab/blob/a32562443897284aee8432bcd7a6f0851b81a394";
  const file = (date: string, expected: string) => {
    const pathname = "/verification/receiver-" + date + ".json.gz";
    const bytes = readFileSync(path.join(process.cwd(), "public", pathname));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== expected) throw new Error("Controlled receiver archive changed");
    return { date, url: siteUrl(pathname), bytes: bytes.length, sha256 };
  };
  return {
    format: "sbl-loopback-replay/1", compression: "gzip", verifier: source + "/scripts/verify-receiver-samples.py",
    archives: [
      file("2026-12-25", "60ba38cf51e79408ed592ae30da7064c38a89531fc12578649a039e1b5eab649"),
      file("2026-12-26", "97a5921f8479812fa0e60f78db62f743ab546b06af42ee0c5da36a2cd7425f64")
    ]
  };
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

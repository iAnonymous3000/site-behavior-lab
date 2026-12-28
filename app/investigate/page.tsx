import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SiteChrome } from "@/app/_components/site-chrome";
import { sitePagesBasePath } from "@/lib/site-url";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sha256BytesHex } from "@/lib/sha256";
import { readStatusManifestV3 } from "@/lib/status-snapshot";
import { parseStrictJson } from "@/lib/strict-json";
import { prepareInspection } from "@/lib/v3/inspect";
import { publicEdition } from "@/lib/v3/cases/library";
import { packEdition } from "@/lib/v3/cases/edition";
import { packPageReportV3 } from "@/lib/v3/report-page-props";
import { caseRows } from "@/lib/v3/cases/rows";
import { InspectionDesk } from "./desk";

export const metadata = publicPageMetadata({
  path: "/investigate/",
  title: "Investigate a website visit",
  description: "Investigate a public website online, compare privacy signals and supported refusals, or inspect saved requests and cookie evidence privately."
});

// Include one small public example in the build. Opening or clearing a file
// must not require a visit, an API, a CDN lookup or even a network connection.
function publishedExample() {
  const read = (name: string) => readFileSync(join(process.cwd(), "public", "v3", name));
  const { reports } = readStatusManifestV3(read("manifest.json"));
  const candidates = reports.filter(r => r.bytes && r.bytes <= 230_000 && r.sha256)
    .sort((a, b) => (a.bytes ?? 0) - (b.bytes ?? 0));
  for (const entry of candidates) {
    const bytes = read(entry.file);
    if (bytes.length !== entry.bytes || sha256BytesHex(bytes) !== entry.sha256) throw new Error("Invalid example bytes");
    const report = prepareInspection(parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (report.reportId !== entry.reportId || report.canonicalDomain !== entry.canonicalDomain ||
        report.scannedAt !== entry.scannedAt) throw new Error("Mismatched example identity");
    const arm = report.leadArm;
    if (arm.loadOutcome === "ok" && arm.probes.network.status === "complete" &&
        arm.network.some(r => r.thirdParty) && arm.cookies.length) {
      return { report: packPageReportV3(report), sha256: entry.sha256 };
    }
  }
  return null;
}

export default function InvestigatePage() {
  return (
    <SiteChrome activePath="/investigate/" shellClassName="da">
      <InspectionDesk example={publishedExample()} edition={packEdition(publicEdition())} rows={caseRows()} base={sitePagesBasePath()} />
    </SiteChrome>
  );
}

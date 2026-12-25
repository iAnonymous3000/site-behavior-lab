import { REPORT_USE_PARAGRAPH } from "@/lib/claim-boundary";
import { readFileSync } from "node:fs";
import path from "node:path";
import { auditV3Coverage } from "@/lib/v3/measurement-coverage";
import type { Metadata } from "next";
import Link from "next/link";
import { SiteChrome } from "@/app/_components/site-chrome";
import { CorpusExplorerV3 } from "@/app/_components/v3/CorpusExplorerV3";
import styles from "@/app/v3/v3.module.css";
import { publicPageMetadata } from "@/lib/seo-metadata";
import "@/app/_design/fonts.css";
import "@/app/_design/tokens.css";
import "@/app/_design/base.css";
import "@/app/_design/components.css";
import "@/app/_design/pages.css";

export const metadata: Metadata = publicPageMetadata({
  path: "/v3/",
  title: "Compare website privacy across browser visits",
  description:
    "Explore public scans and compare what the browser recorded under different settings, including requests, cookies and tracking signals."
});

export default function V3HomePage() {
  const read = (file: string) => readFileSync(path.join(process.cwd(), "public", "v3", file));
  const sample = auditV3Coverage(read("manifest.json"), read);
  const network = sample.coverage.find(row => row.family === "network")!;
  return (
    <SiteChrome activePath="/v3/" shellClassName="da">
      <div className={styles.page}>
        <nav className="page-breadcrumbs" aria-label="Breadcrumb">
          <ol>
            <li><Link href="/" prefetch={false}>Home</Link></li>
            <li aria-hidden="true">/</li>
            <li aria-current="page">Website privacy scans</li>
          </ol>
        </nav>
        <CorpusExplorerV3 approvedUse={REPORT_USE_PARAGRAPH} published={{
          version: sample.scannerVersion, baselines: sample.baselines, attempted: sample.selection?.attempted, partial: network.reported.partial
        }} />
      </div>
    </SiteChrome>
  );
}

import { REPORT_USE_PARAGRAPH } from "@/lib/claim-boundary";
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
  path: "/v3/explorer/",
  title: "Search website privacy reports",
  description:
    "Search recorded visits by website, service or tracking signal. Open a report to review requests, cookies and checks that could not finish."
});

export default function V3ExplorerPage() {
  return (
    <SiteChrome activeSection="/directory/" shellClassName="da">
      <div className={styles.page}>
        <nav className="page-breadcrumbs" aria-label="Breadcrumb">
          <ol>
            <li><Link href="/" prefetch={false}>Home</Link></li>
            <li aria-hidden="true">/</li>
            <li><Link href="/directory/" prefetch={false}>Scanned sites</Link></li>
            <li aria-hidden="true">/</li>
            <li aria-current="page">Search reports</li>
          </ol>
        </nav>
        <CorpusExplorerV3 approvedUse={REPORT_USE_PARAGRAPH} searchOnly />
      </div>
    </SiteChrome>
  );
}

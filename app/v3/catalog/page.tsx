import type { Metadata } from "next";
import Link from "next/link";
import { SiteChrome } from "@/app/_components/site-chrome";
import { CatalogExplorerV3 } from "@/app/_components/v3/CatalogExplorerV3";
import styles from "@/app/v3/v3.module.css";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { getCatalogDirectoryV3 } from "@/lib/v3/dev-mode";
import "@/app/_design/fonts.css";
import "@/app/_design/tokens.css";
import "@/app/_design/base.css";
import "@/app/_design/components.css";
import "@/app/_design/pages.css";

export const metadata: Metadata = publicPageMetadata({
  path: "/v3/catalog/",
  title: "V3 service catalog and footprint estimates",
  description:
    "Find services and organizations in recorded visits. See which sites contacted them and why a match cannot predict the effect of blocking."
});

export default function V3CatalogPage() {
  const { stats, entries, parentOrgs } = getCatalogDirectoryV3();

  return (
    <SiteChrome activeSection="/catalog/" shellClassName="da">
      <div className={styles.page}>
        <nav className="page-breadcrumbs" aria-label="Breadcrumb">
          <ol>
            <li><Link href="/" prefetch={false}>Home</Link></li>
            <li aria-hidden="true">/</li>
            <li><Link href="/catalog/" prefetch={false}>Catalog</Link></li>
            <li aria-hidden="true">/</li>
            <li aria-current="page">V3 service catalog</li>
          </ol>
        </nav>
        <CatalogExplorerV3
          entries={entries}
          parentOrgs={parentOrgs}
          totalDomains={stats.domains}
        />
      </div>
    </SiteChrome>
  );
}

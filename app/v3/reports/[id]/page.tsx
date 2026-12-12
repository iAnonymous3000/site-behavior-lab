import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { staticAssetPath } from "@/app/client-runtime";
import { SiteChrome } from "@/app/_components/site-chrome";
import { ReportViewV3 } from "@/app/_components/v3/ReportViewV3";
import styles from "@/app/v3/v3.module.css";
import { siteBaseUrl, siteUrl } from "@/lib/site-url";
import { toPublicScanReportV3 } from "@/lib/v3/public-report";
import { getV3RuntimeContext, loadServableReportV3 } from "@/lib/v3/runtime/store-context";
import { formatCountWithCoverageV3, isPartialNetworkCoverageV3 } from "@/lib/v3/scanner/summary";
import { formatLoadOutcomeV3 } from "@/lib/v3/schema";
import { V3_REPORT_ID_RE } from "@/lib/v3/storage/blob-store";
import "@/app/_design/fonts.css";
import "@/app/_design/tokens.css";
import "@/app/_design/base.css";
import "@/app/_design/components.css";
import "@/app/_design/pages.css";

export const dynamic = "force-dynamic";

const loadCachedReportV3 = cache(async (id: string) => {
  if (!V3_REPORT_ID_RE.test(id)) return null;
  const ctx = await getV3RuntimeContext();
  const servable = await loadServableReportV3(ctx, id);
  if (!servable || (servable.expiresAt != null && !(Date.parse(servable.expiresAt) > Date.now()))) return null;
  return { report: toPublicScanReportV3(servable.report), expiresAt: servable.expiresAt };
});

export async function generateMetadata(context: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await context.params;
  const report = (await loadCachedReportV3(id))?.report;
  if (!report) {
    return { title: "Report not found", alternates: { canonical: null }, robots: { index: false, follow: false } };
  }
  const arm = report.leadArm;
  const partialNet = isPartialNetworkCoverageV3(arm);
  const cookieSummary =
    arm.probes.cookies.status === "complete"
      ? `, ${arm.summary.cookiesTotal} cookies`
      : arm.probes.cookies.status === "partial"
        ? `, at least ${arm.summary.cookiesTotal} cookies`
        : arm.probes.cookies.status === "unavailable"
          ? ", cookie capture unavailable"
          : "";
  const description =
    arm.loadOutcome !== "ok"
      ? `Site Behavior Lab multi-arm report for ${report.canonicalDomain}: ${formatLoadOutcomeV3(arm.loadOutcome)}.`
      : arm.probes.network.status === "unavailable"
        ? `Site Behavior Lab multi-arm report for ${report.canonicalDomain}: network capture was unavailable.`
        : `Site Behavior Lab multi-arm report for ${report.canonicalDomain}: ${formatCountWithCoverageV3(arm.summary.thirdPartyDomains, partialNet)} third-party domains${cookieSummary}.`;
  const title = `${report.canonicalDomain}: Multi-Arm Behavior Report`;
  // Served only by the scan host and noindex, so no canonical; a social
  // unfurl still needs this report's own address, not the home page's.
  const pageUrl = `${siteBaseUrl()}/v3/reports/${id}`;
  // A child openGraph replaces the root's, so name the card image the root file gave.
  const cardImage = siteUrl("/opengraph-image");
  return {
    title,
    description,
    alternates: { canonical: null },
    robots: { index: false, follow: false, noarchive: true },
    openGraph: { title, description, type: "article", url: pageUrl, images: [{ url: cardImage, width: 1200, height: 630, alt: "Site Behavior Lab" }] },
    twitter: { card: "summary_large_image", title, description, images: [cardImage] }
  };
}

export default async function V3ReportPage(context: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await context.params;
  const saved = await loadCachedReportV3(id);
  if (!saved || (saved.expiresAt != null && !(Date.parse(saved.expiresAt) > Date.now()))) notFound();
  const { report, expiresAt } = saved;

  return (
    <SiteChrome activePath="/directory/" shellClassName="da">
      <div className={styles.page}>
        <nav className="page-breadcrumbs" aria-label="Breadcrumb">
          <ol>
            <li><a href={staticAssetPath("/")}>Home</a></li>
            <li aria-hidden="true">/</li>
            <li><a href={staticAssetPath("/directory/")}>Scanned sites</a></li>
            <li aria-hidden="true">/</li>
            <li aria-current="page">{report.canonicalDomain}</li>
          </ol>
        </nav>
        <ReportViewV3 report={report} expiresAt={expiresAt} />
      </div>
    </SiteChrome>
  );
}

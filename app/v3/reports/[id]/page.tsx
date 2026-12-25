import { REPORT_USE_PARAGRAPH } from "@/lib/claim-boundary";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { staticAssetPath } from "@/app/client-runtime";
import { SiteChrome } from "@/app/_components/site-chrome";
import { Permalink } from "./permalink";
import styles from "@/app/v3/v3.module.css";
import { publicLibraryUrl, siteBaseUrl, sitePagesBasePath, siteUrl } from "@/lib/site-url";
import { readStatusManifestV3 } from "@/lib/status-snapshot";
import { qualifyPageSubjectV3 } from "@/lib/v3/page-subject";
import { packPageReportV3 } from "@/lib/v3/report-page-props";
import { toPublicScanReportV3 } from "@/lib/v3/public-report";
import { storedReportV3Digest } from "@/lib/v3/redaction";
import { isReportLiveV3 } from "@/lib/v3/report-expiry";
import { getV3RuntimeContext, loadServableReportV3, type ServableReportV3 } from "@/lib/v3/runtime/store-context";
import { armCountDisplayV3 } from "@/lib/v3/count-format";
import { formatLoadOutcomeV3 } from "@/lib/v3/schema";
import { V3_REPORT_ID_RE } from "@/lib/v3/storage/blob-store";
import "@/app/_design/fonts.css";
import "@/app/_design/tokens.css";
import "@/app/_design/base.css";
import "@/app/_design/components.css";
import "@/app/_design/pages.css";

export const dynamic = "force-dynamic";

// The permalink can show a readable report before its client chunks arrive.
// Capture only this report's tab choices, ahead of React's document listener
// (which can stop a discrete event during hydration). The tablist ref claims
// the last choice at commit. Keep this script static and free of report data.
const earlyEvidenceTabs = `(() => {
  const page = document.currentScript.parentElement;
  const events = new AbortController();
  let choice;
  page.takeEvidenceTab = () => {
    events.abort();
    delete page.takeEvidenceTab;
    return choice;
  };
  function choose(event) {
    if (!page.isConnected) return page.takeEvidenceTab();
    const tab = event.target.closest?.('[data-evidence-tabs] > button[role="tab"]');
    if (!tab || !page.contains(tab)) return;
    let next = tab;
    if (event.type === 'keydown') {
      const tabs = Array.from(tab.parentElement.querySelectorAll('button[role="tab"]'));
      const index = tabs.indexOf(tab);
      if (event.key === 'Home') next = tabs[0];
      else if (event.key === 'End') next = tabs.at(-1);
      else if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
      else if (event.key === 'ArrowLeft') next = tabs.at(index - 1);
      else return;
      event.preventDefault();
    }
    choice = next.value;
    next.focus();
  }
  for (const type of ['click', 'keydown']) {
    window.addEventListener(type, choose, { capture: true, signal: events.signal });
  }
})();`;

// A permanent corpus row can outlive its publication or come from a
// different seed directory. Match the library manifest before projection.
async function publishedFiles(id: string, { visibility, expiresAt, verifiedDigest, report }: ServableReportV3) {
  if (visibility !== "corpus" || expiresAt !== null || report.reportId !== id) return null;
  try {
    const bytes = await readFile(path.join(process.cwd(), "public", "v3", "manifest.json"));
    const entry = readStatusManifestV3(bytes).reports.find(row => row.reportId === id);
    if (!entry || entry.canonicalDomain !== report.canonicalDomain || entry.scannedAt !== report.scannedAt ||
        entry.reportDigest !== (verifiedDigest ?? storedReportV3Digest(report))) return null;
    const base = publicLibraryUrl(`${sitePagesBasePath()}/v3`);
    return { markdown: `${base}/summaries/${id}/report.md`, json: `${base}/${entry.file}` };
  } catch {
    // The reader has independently verified this report. A missing or
    // invalid publication manifest only removes the library links.
    return null;
  }
}

const loadCachedReportV3 = cache(async (id: string) => {
  if (!V3_REPORT_ID_RE.test(id)) return null;
  try {
    const ctx = await getV3RuntimeContext();
    const servable = await loadServableReportV3(ctx, id);
    if (!servable || !isReportLiveV3(servable.expiresAt, Date.now())) return null;
    const files = await publishedFiles(id, servable);
    return { report: toPublicScanReportV3(servable.report), expiresAt: servable.expiresAt, files };
  } catch {
    // Page rendering can log the thrown error, including a storage key or path.
    throw new Error("Could not read the saved report.");
  }
});

// Metadata and page rendering can consume the same projection at different times.
async function loadLiveReportV3(id: string) {
  const saved = await loadCachedReportV3(id);
  return saved && isReportLiveV3(saved.expiresAt, Date.now()) ? saved : null;
}

export async function generateMetadata(context: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await context.params;
  // The page still throws on a failed store read. Metadata must not turn
  // a temporary failure into a missing report or interfere with recovery.
  const saved = await loadLiveReportV3(id).catch(() => undefined);
  if (!saved) {
    return {
      title: saved === null ? "Report not found" : "Report unavailable",
      alternates: { canonical: null }, robots: { index: false, follow: false }
    };
  }
  const { report } = saved;
  const arm = qualifyPageSubjectV3(report.leadArm, report.provenance.scannerVersion);
  const network = armCountDisplayV3(arm, "network");
  const cookies = armCountDisplayV3(arm, "cookies");
  const { cookiesTotal, thirdPartyDomains } = arm.summary;
  const cookieSummary = cookies.label === "Unavailable" ? ", cookie capture unavailable"
    : cookies.label ? ""
    : cookies.partial && !cookiesTotal ? ", cookie count unknown (partial capture)"
    : `, ${cookies.format(cookiesTotal)} ${cookiesTotal === 1 ? "cookie" : "cookies"}`;
  const observation = arm.loadOutcome !== "ok" ? formatLoadOutcomeV3(arm.loadOutcome)
    : network.label ? "network capture was unavailable"
    : network.partial && !thirdPartyDomains ? "third-party domain count unknown (partial capture)"
    : `${network.format(thirdPartyDomains)} third-party ${thirdPartyDomains === 1 ? "domain" : "domains"}${cookieSummary}`;
  const description = `Site Behavior Lab report for ${report.canonicalDomain}: ${observation}.`;
  const title = report.comparisonArms.length
    ? `${report.canonicalDomain} · Website behavior report · ${1 + report.comparisonArms.length} planned visits`
    : `${report.canonicalDomain} · Single-visit behavior report`;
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
  const saved = await loadLiveReportV3(id);
  if (!saved) notFound();
  const { report, expiresAt } = saved;

  return (
    <SiteChrome activeSection="/directory/" shellClassName="da">
      <div className={styles.page} data-v3-report-page>
        <script dangerouslySetInnerHTML={{ __html: earlyEvidenceTabs }} />
        <nav className="page-breadcrumbs" aria-label="Breadcrumb">
          <ol>
            <li><a href={staticAssetPath("/")}>Home</a></li>
            <li aria-hidden="true">/</li>
            <li><a href={staticAssetPath("/directory/")}>Scanned sites</a></li>
            <li aria-hidden="true">/</li>
            <li aria-current="page">{report.canonicalDomain}</li>
          </ol>
        </nav>
        <Permalink approvedUse={REPORT_USE_PARAGRAPH} report={packPageReportV3(report)} expiresAt={expiresAt} publishedFiles={saved.files} />
      </div>
    </SiteChrome>
  );
}

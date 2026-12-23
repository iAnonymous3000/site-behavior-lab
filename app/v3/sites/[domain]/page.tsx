import type { Metadata } from "next";
import { partyKey } from "@/lib/domain-utils";
import { notFound } from "next/navigation";
import { staticAssetPath } from "@/app/client-runtime";
import { SiteChrome } from "@/app/_components/site-chrome";
import { SiteHistoryViewV3 } from "@/app/_components/v3/SiteHistoryViewV3";
import styles from "@/app/v3/v3.module.css";
import { siteBaseUrl, siteUrl } from "@/lib/site-url";
import { getV3RuntimeContext } from "@/lib/v3/runtime/store-context";
import { isSiteHistoryDomainV3 } from "@/lib/v3/schema";
import "@/app/_design/fonts.css";
import "@/app/_design/tokens.css";
import "@/app/_design/base.css";
import "@/app/_design/components.css";
import "@/app/_design/pages.css";

export const dynamic = "force-dynamic";

function safeDecodeDomain(raw: string): string | null {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const normalized = decoded.trim().toLowerCase();
  return isSiteHistoryDomainV3(normalized) ? partyKey(normalized) : null;
}

export async function generateMetadata(context: {
  params: Promise<{ domain: string }>;
}): Promise<Metadata> {
  const { domain } = await context.params;
  const normalized = safeDecodeDomain(domain);
  if (!normalized) return { title: "Site not found", alternates: { canonical: null }, robots: { index: false, follow: false } };
  const title = `Public scan history for ${normalized}`;
  const description = `Browse public scans of ${normalized} and compare compatible visits when available.`;
  // Served only by the scan host and noindex, as the report page is; the
  // social unfurl names this page's own address, not the home page's.
  const pageUrl = `${siteBaseUrl()}/v3/sites/${normalized}`;
  // A child openGraph replaces the root's, so name the card image the root file gave.
  const cardImage = siteUrl("/opengraph-image");
  return {
    title,
    description,
    alternates: { canonical: null },
    robots: { index: false, follow: false, noarchive: true },
    openGraph: { title, description, type: "website", url: pageUrl, images: [{ url: cardImage, width: 1200, height: 630, alt: "Site Behavior Lab" }] },
    twitter: { card: "summary_large_image", title, description, images: [cardImage] }
  };
}

async function renderHistory(domain: string) {
  const ctx = await getV3RuntimeContext();
  // Use the corpus API's readiness check before reading even the first page.
  const pending = await ctx.ensureSeedCorpus?.();
  if (pending) {
    const seconds = pending.retryAfterSeconds;
    return (
      <section className={styles.panel}>
        <h1 className={styles.title}>Scan history for {domain}</h1>
        <p className={styles.subtitle} role="status">
          Scan history is temporarily unavailable. The index is incomplete. Try again in {seconds} {seconds === 1 ? "second" : "seconds"}.
        </p>
        <a className={styles.link} href={staticAssetPath(`/v3/sites/${domain}`)}>Reload history</a>
      </section>
    );
  }
  const now = new Date().toISOString();
  const [history, totalHistoryCount] = await Promise.all([
    ctx.reportIndex.getSiteHistory(domain, 30, now),
    ctx.reportIndex.countSiteHistory(domain, now)
  ]);
  return <SiteHistoryViewV3 key={domain} domain={domain} history={history} totalHistoryCount={totalHistoryCount} />;
}

export default async function V3SiteHistoryPage(context: {
  params: Promise<{ domain: string }>;
}) {
  const { domain } = await context.params;
  const normalized = safeDecodeDomain(domain);
  if (!normalized) notFound();

  return (
    <SiteChrome activeSection="/directory/" shellClassName="da">
      <div className={styles.page}>
        <nav className="page-breadcrumbs" aria-label="Breadcrumb">
          <ol>
            <li><a href={staticAssetPath("/")}>Home</a></li>
            <li aria-hidden="true">/</li>
            <li><a href={staticAssetPath("/directory/")}>Scanned sites</a></li>
            <li aria-hidden="true">/</li>
            <li aria-current="page">{normalized}</li>
          </ol>
        </nav>
        {await renderHistory(normalized)}
      </div>
    </SiteChrome>
  );
}

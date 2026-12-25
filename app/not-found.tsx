import type { Metadata } from "next";
import { FileQuestion } from "lucide-react";
import { DEFAULT_REPORT_MAX_COUNT } from "@/lib/report-share-retention";
import { DEFAULT_V3_REPORT_MAX_AGE_DAYS } from "@/lib/v3/share-retention";
import { staticAssetPath } from "./client-runtime";
import { SiteChrome } from "./_components/site-chrome";

// Without this the 404 inherits the root layout, so a dead report permalink produced a
// tab title, bookmark, history entry, canonical link, and social card that all claimed
// to be the scanner home page while the body said the report was missing. Next.js
// always injects `<meta name="robots" content="noindex"/>` for the not-found route, so
// `robots: null` clears the root layout's `index, follow` without emitting a second
// conflicting robots tag, and `alternates: { canonical: null }` drops the home canonical.
export const metadata: Metadata = {
  title: "Report or page not available",
  description:
    "The link may be incomplete or expired, or a newer set of examples may have replaced the report. Browse the retained public evidence library instead.",
  robots: null,
  alternates: { canonical: null },
  openGraph: {
    title: "Report or page not available · Site Behavior Lab",
    description: "The link may be incomplete or expired, or a newer set of examples may have replaced the report."
  },
  twitter: {
    card: "summary_large_image",
    title: "Report or page not available · Site Behavior Lab",
    description: "The link may be incomplete or expired, or a newer set of examples may have replaced the report."
  }
};

// In the shared shell, so a reader who followed an expired link keeps the site
// navigation and the trust links rather than a lone card with two buttons.
export default function NotFound() {
  return (
    <SiteChrome shellClassName="da">
      <section className="side-card route-state-card" aria-labelledby="not-found-title">
        <FileQuestion size={32} aria-hidden="true" />
        <p className="eyebrow">Evidence not found</p>
        <h1 id="not-found-title">This report or page is not available.</h1>
        <p>
          The link may be incomplete or expired. Each refresh replaces the published v3 examples.
          Earlier examples remain in the repository history. You can browse the current collection below.
        </p>
        <p>
          Shared links to live v3 scan reports expire after {DEFAULT_V3_REPORT_MAX_AGE_DAYS} days on the public
          scanner. A self-hosted scanner can set a shorter lifetime. Legacy v1/v2 report shares could also be pruned once{" "}
          {DEFAULT_REPORT_MAX_COUNT} newer shares were saved.
        </p>
        <div className="route-state-actions">
          <a className="primary-button" href={staticAssetPath("/")}>Scan a site</a>
          <a className="secondary-button" href={staticAssetPath("/directory/")}>Browse reports</a>
        </div>
      </section>
    </SiteChrome>
  );
}

import { SiteChrome } from "@/app/_components/site-chrome";
import "@/app/_design/reading-imports";
import { publicPageMetadata } from "@/lib/seo-metadata";
import Link from "next/link";

export const dynamic = "force-static";
export const metadata = publicPageMetadata({
  title: "Privacy hubs read as the policy",
  description: "Why the policy cards of 52 committed reports that read a privacy hub as the site's policy are not evidence that the policy omits a company.",
  path: "/corrections/policy-hub-reads/"
});

export default function PolicyHubReadsCorrectionPage() {
  return <SiteChrome shellClassName="da"><div className="legal-page"><section className="legal-section">
    <h1>Privacy hubs read as the policy</h1>
    <p>Correction SBL-CORR-2026-005 is a reviewed clarification for 52 committed reports. In each, the privacy-policy cross-check read a privacy hub, a page that links to the site&apos;s policy without containing it, as the policy itself. The reports and their provenance are unchanged. The <Link href="/corrections/" prefetch={false}>public ledger</Link> identifies every affected report. Two of them are redacted copies that replaced their originals for privacy under SBL-CORR-2026-004, so the ledger names those two through their originals, and the copies carry this clarification.</p>
    <h2>What the reports published</h2>
    <p>The cross-check reads the page a site&apos;s privacy link leads to and looks there for the names of the tracking companies the visit sent requests to. On five sites in the committed corpus that page is a hub: the Guardian&apos;s /info/privacy page, Discover&apos;s and Walgreens&apos; privacy centers, Capital One&apos;s privacy protections page, and Home Depot&apos;s privacy and security center. Each links to a policy it does not contain. The original policy cards treated a missing name on a hub as a possible omission from the policy. When this clarification was published on October 19, 2026, the 52 cards listed 245 such company mentions across the reports. In 100 instances the site&apos;s policy as published on October 18, 2026 named the company. The Guardian&apos;s October 12 report listed ten, among them The Trade Desk, LiveRamp, Criteo, Lotame and Comscore, all five named in its privacy policy.</p>
    <h2>What changed</h2>
    <p>Since policy-text-cross-check@10, the scanner withholds a read and compares none of its text when three things hold. The page&apos;s title and top-level headings name no policy, notice, statement, terms or practices. Its text holds under 3,000 characters of prose sentences. And it links to another document the scanner would read as the site&apos;s policy. Only pages written mostly in Latin script are judged. Of the five hubs, the rule withholds the Guardian&apos;s, Discover&apos;s, Capital One&apos;s and Home Depot&apos;s, and their October 19 reports publish no policy card. @10 counted that prose in the page&apos;s whole text. Walgreens&apos; privacy center holds 7,457 characters of it, most of them in a consent manager&apos;s preference center the page has not opened and in tabs it has not selected. Since policy-text-cross-check@11, prose in a closed panel does not count: a dialog the page has not opened or a tab panel it has not selected, which the browser does not render. A section the page folds in place still counts. When the text without closed panels cannot be read in full, the whole text is measured, as @10 measured it. Outside its closed panels, Walgreens&apos; privacy center holds 935 characters of prose, so @11 withholds it too.</p>
    <h2>What remains</h2>
    <p>The current reader uses this clarification to withhold the policy comparison on the cited reports, including the two redacted copies. The counts above describe the original review. The saved results do not record the links on the page, so they cannot identify every other hub read. The review excluded reports that already said the cross-check was not established at the time. Earlier clarifications of these reports still apply. The clarification covers all ten Walgreens reports that listed companies from its privacy center between July 27 and October 19. A Walgreens report recorded before @11 that is not cited, such as a scan saved on the public scanner, can list companies the same way. A hub with 3,000 characters of prose outside its closed panels is still read as the policy. @11 finds those panels by their markup, so Walgreens&apos; privacy center would be read again if its page stopped marking them as dialogs and tab panels.</p>
  </section></div></SiteChrome>;
}

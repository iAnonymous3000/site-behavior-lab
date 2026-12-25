import { sitePagesBasePath } from "@/lib/site-url";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { SiteChrome } from "../_components/site-chrome";
import "@/app/_design/reading-imports";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  title: "Glossary: the terms reports use",
  description:
    "Plain-language definitions of the terms Site Behavior Lab reports use: Brave Shields, Global Privacy Control, third parties, catalog matches, tracking-service requests, provenance, fingerprinting, and more.",
  path: "/glossary/"
});

type GlossaryEntry = {
  id: string;
  term: string;
  definition: string;
};

// Every entry follows the same rule as the report copy: lead with what the
// thing does, attach the brand or acronym, and state the limits of the
// evidence. Anchor ids are stable so reports and docs can deep-link them.
const ENTRIES: GlossaryEntry[] = [
  {
    id: "brave-shields",
    term: "Brave Shields",
    definition:
      "Brave’s built-in ad and tracker blocker. Site Behavior Lab uses Brave’s ad-block engine and filter lists in Chromium. A v3 report shows how Standard and Aggressive rules apply to recorded HTTP requests. Standard exempts most requests to the site itself. The historical v1 and v2 scanner applied every list to those requests. Neither simulation hides page elements or reproduces all the protections of the Brave browser."
  },
  {
    id: "brave-would-block",
    term: "“Matched Shields filter lists”",
    definition:
      "A filter match means a request met a rule. A blocked request is one the scanner actually stopped. The difference in third-party request counts between visits can be larger or smaller. Blocking a script can prevent later requests from starting, and traffic can vary between visits even with identical settings."
  },
  {
    id: "gpc",
    term: "Global Privacy Control (GPC)",
    definition:
      "A browser signal asking a site to refrain from selling or sharing your data. A GPC comparison visits the page with and without the signal. The v3 report JSON records the Sec-GPC header on requests where the scanner observed it. A change in request counts cannot establish whether the site honored the preference."
  },
  {
    id: "third-party",
    term: "Third party",
    definition:
      "A host outside the page’s registrable domain. For example, shop.example.com and cdn.example.com belong to the same site, while cdn.example.org is a third party. A different domain alone tells you neither who operates it nor whether a request involves tracking."
  },
  {
    id: "known-service",
    term: "Catalog-matched request",
    definition:
      "In v1 and v2 reports, one retained direct request whose recorded host matched a reviewed service-catalog suffix. Only third-party rows are labeled for this count. It covers all roles, including operational services. In v3, a service label can also appear on requests to the site itself."
  },
  {
    id: "tracking-service-request",
    term: "Third-party tracking-service request",
    definition:
      "In v1 and v2 reports, a catalog-matched request to a service with a tracking-related role. The v3 tracking count also considers Aggressive Shields rules and third-party tracking services contacted during redirects. Each request row counts at most once, even if several redirect hops qualify. An unmatched service can still track."
  },
  {
    id: "tracking-service-entity",
    term: "Tracking-service entity",
    definition:
      "One named service in the historical tracking-service request count. Several domains and many requests can belong to one service. A v3 report also groups services by parent organization when the catalog identifies the owner."
  },
  {
    id: "tracking-alias",
    term: "Tracking alias (CNAME cloaking)",
    definition:
      "A site subdomain that points through a DNS alias to a service classified as a tracker. The address can look like part of the site. Check the CNAME chain and the recorded request separately. An alias alone cannot establish delivery or intent."
  },
  {
    id: "fingerprinting",
    term: "Fingerprint-like calls",
    definition:
      "Calls to browser APIs (canvas, WebGL, audio, WebRTC) that can help distinguish your device from others. Many uses are legitimate, such as charts and media, so reports count the calls, flag matched behavior patterns, and treat them as review prompts rather than proof of tracking."
  },
  {
    id: "provenance",
    term: "Provenance",
    definition:
      "What the report records about where a request came from. A live scan uses the initiator Chromium reported, when available. A script that sends a request on behalf of another can receive credit for it. An imported Brave PageGraph capture can also show which script injected the one that started the request. For a report as a whole, provenance covers the recorded scanner version, build, browser, region and settings."
  },
  {
    id: "keystroke-capture",
    term: "Typing test",
    definition:
      "The scanner enters a synthetic value without submitting the form. A live v3 visit counts up to six fields that keep the value across the page, its frames and open shadow roots. It checks recorded HTTP requests and outgoing WebSocket frames for the value reaching a third party or a site host that aliases to a tracker. If no field kept the value, the test cannot establish whether the page would send it. The historical v1 and v2 scanner tested up to eight fields in the top document’s viewport and checked HTTP requests only."
  },
  {
    id: "advertising-pixels",
    term: "Advertising pixels",
    definition:
      "Requests to advertising services such as Meta, TikTok and X. A report can show a recognized event name such as Purchase, even when no purchase occurred. It generalizes custom event names and records which recognized identifier fields carried a value. The report omits the values and cannot confirm their contents or how they were hashed."
  },
  {
    id: "consent-diff",
    term: "Consent comparison",
    definition:
      "Visits with different cookie banner choices. The homepage observes banners without making a choice. Older reports and controlled studies can compare acceptance with refusal. An online investigation can test a supported refusal. Requests before a choice still count. Early v1 reports counted a click when the scanner sent it. Later versions required a visible reaction from the control. A v1 report cannot tell you which rule applied or whether the site saved the choice. A v2/r2 report can also record the consent platform’s account of the choice."
  }
];

export default function GlossaryPage() {
  return (
    <SiteChrome activePath="/glossary/" shellClassName="da">
      <div className="legal-page">
        <header className="legal-header">
          <p className="eyebrow">Glossary</p>
          <h1>The terms reports use</h1>
          <p>
            New scans use <a href={sitePagesBasePath() + "/methodology/#v3-visit"}>v3</a>. Check the scanner version before
            comparing reports. The <a href={sitePagesBasePath() + "/methodology/#historical-scanner"}>v1 and v2 scanner</a>{" "}
            measured some things differently.
          </p>
        </header>

        {ENTRIES.map((entry) => (
          <section className="legal-section" key={entry.id} id={entry.id}>
            <h2>{entry.term}</h2>
            <p>{entry.definition}</p>
          </section>
        ))}
      </div>
    </SiteChrome>
  );
}

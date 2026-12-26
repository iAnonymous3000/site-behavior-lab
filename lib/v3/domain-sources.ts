import { federalRegistration, registrySource, type Registration } from "./federal-registry";

/** Dated reading aids. No site-provided URL or inferred parent company is a
 * source. A row explains the domain group only, never every host below it. */
const tags = "https://developers.google.com/tag-platform/security/guides/csp?hl=en";
const ads = "https://policies.google.com/technologies/ads?hl=en";
const advertising = {
  organization: "Google",
  basis: "Google lists this domain among those that can set advertising cookies. Check the actual route and response.",
  url: ads
};
type Source = { organization: string; basis: string; url: string; program?: string; registry?: string };
const sources: Readonly<Record<string, Source>> = {
  "googletagmanager.com": {
    organization: "Google", url: tags,
    basis: "Google documents www.googletagmanager.com for both tag containers and Analytics. The domain alone cannot distinguish them."
  },
  "google-analytics.com": {
    organization: "Google", url: tags,
    basis: "Google lists this domain for Analytics connections. A script or image load alone cannot establish an analytics event."
  },
  "google.com": {
    organization: "Google", url: tags,
    basis: "Google lists hosts on this domain for several services. Check the host and route before naming a product."
  },
  "gstatic.com": {
    organization: "Google", url: tags,
    basis: "Google documents fonts.gstatic.com for font delivery. Other hosts and resources may serve different functions."
  },
  "doubleclick.net": advertising,
  "googlesyndication.com": advertising,
  "googleadservices.com": advertising,
  "youtube.com": {
    organization: "YouTube", url: "https://developers.google.com/youtube/player_parameters",
    basis: "YouTube documents www.youtube.com/embed/ for embedded players. A connection alone cannot establish playback."
  },
  "digitalgov.gov": {
    organization: "U.S. General Services Administration",
    url: "https://github.com/digital-analytics-program/gov-wide-code/blob/27c2f2a0533661db3d1a28f4b8c7e129d1c95840/README.md", program: "https://digital.gov/guides/dap/",
    basis: "The Digital Analytics Program documents a shared script on dap.digitalgov.gov. Check the exact host, script and agency participation."
  },
  "facebook.net": {
    organization: "Meta", url: "https://developers.facebook.com/docs/meta-pixel/get-started/",
    basis: "Meta’s Pixel example loads fbevents.js from connect.facebook.net. Other scripts can share this host."
  },
  "clarity.ms": {
    organization: "Microsoft", url: "https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-csp",
    basis: "Microsoft lists hosts under this domain for Clarity. Check event evidence before inferring any recording."
  },
  "demdex.net": {
    organization: "Adobe", url: "https://experienceleague.adobe.com/en/docs/audience-manager/user-guide/reference/demdex-calls",
    basis: "Adobe describes calls by both Audience Manager and its identity service. The domain alone cannot separate them."
  },
  "scene7.com": {
    organization: "Adobe", url: "https://experienceleague.adobe.com/en/docs/experience-cloud-kcs/kbarticles/ka-24475",
    basis: "Adobe lists several scene7.com hosts for Dynamic Media delivery. Check the resource type."
  },
  "adsrvr.org": {
    organization: "The Trade Desk",
    url: "https://www.thetradedesk.com/assets/global/Unified-ID-Adoption-Guidelines-for-SSPs-v1.8.pdf#page=2",
    basis: "The Trade Desk’s integration guide describes cookie mapping at this domain. Check the actual endpoint and fields."
  },
  "kastatic.org": {
    organization: "Khan Academy",
    url: "https://support.khanacademy.org/hc/en-us/articles/203580580-Which-sites-domains-do-I-need-to-allow-so-my-students-can-access-all-of-Khan-Academy",
    basis: "Khan Academy includes this domain in its classroom access guide. An allowlist can include outside vendors."
  },
  "guim.co.uk": {
    organization: "The Guardian", url: "https://github.com/guardian/frontend/blob/b385497851b0168415c7a2a56360d20510175762/docs/03-dev-howtos/20-update-overlay-images.md",
    basis: "The Guardian’s frontend guide uses i.guim.co.uk for images. Other hosts can carry different resources."
  },
  "bbci.co.uk": {
    organization: "BBC", url: "https://github.com/bbc/simorgh/blob/4670ed59561653dbd0831eeca26d62be6143479a/src/app/components/Image/README.md",
    basis: "The BBC’s image component uses ichef.bbci.co.uk in an example. This does not identify the operator of every host."
  }
};

export const domainGuide = {
  reviewed: "2026-12-26",
  scope: "Match the exact final registrable domain. The sources document a use or a registration. They cannot establish delivery, ownership, who processed a request or why. Counts and party boundaries stay unchanged.",
  registry: registrySource,
  sources
} as const;

export function domainSource(site: string, target?: Registration | null): Source | null {
  const doc = Object.hasOwn(sources, site) ? sources[site] : null;
  const row = federalRegistration(site);
  if (!row) return doc;
  const same = target && target.domain !== site && target.organization === row.organization;
  const basis = "The U.S. .gov registry listed " + row.organization + " for " + site + " on " + row.asOf + "." +
    (same ? " The target has the same organization listed. These domains are still counted separately." : "") +
    " Check who actually operates the host.";
  return doc ? { ...doc, basis: doc.basis + " " + basis, registry: row.source } :
    { organization: row.organization, basis, url: row.source };
}

/** Reviewed, dated observations. No live lookups. The unit belongs to the
 * publisher. Do not add these to the v3 baseline denominator or infer the
 * behavior of one page from another. See docs/action-studies.md. */
import { sameWebsiteName } from "../website-name";
import index from "./publications.json";

export const actions = ["visit", "consent", "search", "article", "game", "form", "video", "shopping", "gpc"] as const;
export type Action = typeof actions[number];
export const actionNames: Record<Action, string> = {
  visit: "Opening a site", consent: "Accepting or refusing cookies", search: "Searching",
  article: "Reading an article", game: "Playing a game", form: "Entering text before submission",
  video: "Watching a video", shopping: "Shopping and ads", gpc: "Global Privacy Control"
};
export const studyReview = "2026-12-28";
export const studyPage = "https://sitebehavior.org/investigate/actions/";
export type Study = {
  id: string; domain: string; action: Action; title: string;
  kind: "lab" | "external" | "statement";
  coverage: "observed" | "partial" | "untested" | "context";
  publisher: string; source: string; locator: string;
  measured: string | null; published?: string; scope: string; finding: string; limit: string;
  rows?: string[]; sha256?: string; choices?: ReturnType<typeof choiceResult>;
};

// A click followed by a reload does not prove that a preference persisted.
// A missing button is not a completed trial with zero detections.
export function choiceResult(before: number, reject: number | null, accept: number | null) {
  for (const n of [before, reject, accept]) {
    if (n !== null && (!Number.isSafeInteger(n) || n < 0)) throw new Error("Invalid tracker count");
  }
  return {
    unit: "publisher-classified trackers", before,
    afterRejectAndReload: reject, afterAcceptAndReload: accept,
    rejectMinusAccept: reject === null || accept === null ? null : reject - accept,
    savedStateVerified: false
  };
}

function banner(domain: string, date: string, browser: string, report: number, before: number,
  reject: number | null, accept: number | null, gap = "", permalink = false): Study {
  const choices = choiceResult(before, reject, accept);
  const outcome = (n: number | null) => n === null ? "untested" : String(n);
  return {
    domain, id: "choices-" + domain, action: "consent", title: "Cookie banner before and after a choice",
    kind: "external", publisher: "Who Gets My Data",
    source: "https://whogetsmydata.com/" + (permalink ? "scan/" + report : "website/" + domain),
    locator: "Cookie banner test · Scan #" + report + " · " + date,
    measured: date, choices, coverage: choices.rejectMinusAccept !== null ? "observed" :
      reject === null && accept === null ? "untested" : "partial",
    scope: "Homepage in Frankfurt, Germany. Chromium " + browser +
      ". Separate empty profiles. The post-click tests reload and scroll.",
    finding: "The publisher counted " + before + (before === 1 ? " tracker" : " trackers") + " before a choice. " +
      "After rejection and reload · " + outcome(reject) + ". After acceptance and reload · " + outcome(accept) + "." + (gap ? " " + gap : ""),
    limit: "These are the publisher’s detections. No independent readback of a saved preference. " +
      "The open page, other regions, later visits, data retention and individual exposure remain unknown." +
      (permalink ? "" : " The source page can rotate. Check the scan number.")
  };
}

const mozilla = {
  domain: "mozilla.org", kind: "lab", coverage: "observed", publisher: "Site Behavior Lab",
  measured: "2026-12-20", source: "https://sitebehavior.org/investigate/mozilla/controls.json",
  sha256: "0d4772b71526bd5f9f9b9d203a4019958d46ee13d52b7d115ca3e209872ba357"
} as const;
const searchPaper = {
  action: "search", kind: "external", coverage: "observed", publisher: "Chouaki et al. · IMC 2023",
  measured: null, published: "2023", source: "https://brave.com/research/files/search-advertising-imc-2023.pdf",
  locator: "Table 1 and sections 4.1.2 and 4.2", title: "Search results and sponsored links",
  scope: "Desktop search results with cookies accepted, then a separate ad click. The study used EasyList and EasyPrivacy to identify tracker requests.",
  limit: "This historical browser test cannot establish present behavior, server-side sharing, query retention or the behavior of an ordinary result click."
} as const;

function searchStudy(domain: string, click: string): Study {
  return { ...searchPaper, domain, id: "results-" + domain,
    finding: "The study found no filter-list matches for known trackers while rendering search results. " + click };
}

function gamePage(domain: string, median: number): Study {
  return { domain, id: "game-load-" + domain, action: "game", kind: "external", coverage: "partial",
    title: "Opening a game before pressing Play", measured: "2026-09-28",
    publisher: "MANXLAB · CC BY 4.0", source: "https://manxlab.com/research/free-game-trackers/",
    locator: "Portal table and timeline · 60 seconds",
    scope: "US browser. Ten games per portal, three loads each. No click.",
    finding: "The median game page requested resources associated with " + median +
      (median === 1 ? " advertising or tracking company" : " advertising or tracking companies") + " in the first minute.",
    limit: "The study recorded request addresses. Responses, in-game activity, profiling and effects on a particular child were not established. The publisher operates a game site." };
}

function shoppingStudy(domain: string, finding: string): Study {
  return { domain, id: "cart-" + domain, action: "shopping", kind: "external", coverage: "observed",
    title: "Viewing a product and adding it to a cart", measured: null, published: "2023-06-30",
    publisher: "The Markup and KFF Health News",
    source: "https://themarkup.org/pixel-hunt/2023/06/30/need-to-get-plan-b-or-an-hiv-test-online-facebook-may-know-about-it",
    locator: "Paragraph following the annotated Kroger cart request",
    scope: "Chrome DevTools network inspection at a US retailer. One over-the-counter product. Trackers changed during the investigation.",
    finding,
    limit: "Historical browser traffic only. This cannot establish current practice, a completed purchase, how a recipient used the information or why an ad appeared." };
}

function formStudy(domain: string, destination: string, detail: string): Study {
  return { domain, id: "field-" + domain, action: "form", kind: "external", coverage: "observed",
    title: "A test email before form submission", measured: null, published: "2022",
    publisher: "Senol et al. · USENIX Security 2022", source: "https://www.usenix.org/system/files/sec22-senol.pdf",
    locator: "Table 4 · US desktop column · " + domain, scope: "Historical US desktop experiment. No banner action. No form submission.",
    finding: "Researchers reported a request to " + destination + " containing " + detail + " before submission.",
    limit: "Only the tested form and period. This cannot establish current behavior, what happened to a person’s input or what the recipient stored." };
}

function earlierChoice(row: typeof index.archivedChoices[number]): Study {
  const { domain, id, measured, verified, sha256, capped } = row;
  return {
    domain, id: "consent-" + id, kind: "lab", publisher: "Site Behavior Lab", action: "consent",
    coverage: verified ? "partial" : "untested", source: "https://sitebehavior.org/reports/" + id + ".json",
    title: verified ? "Checking both settings on reload" : "No recorded click in either trial",
    locator: "Earlier comparison · accept and reject visits", measured, sha256,
    scope: "Two historical desktop visits." + (capped ? " The request log reached a limit." : ""),
    finding: verified
      ? "The recorded banner checks verified both choices again after reload. The report withheld the traffic comparison because the network region was unknown."
      : "Neither visit recorded a click. Both request logs describe activity without a verified choice.",
    limit: "These visits cannot establish a traffic difference after accepting versus rejecting cookies.",
    rows: verified ? ["/baseline/evidence/consent", "/variant/evidence/consent", "/comparability/perMetric/raw-counts"] :
      ["/baseline/consentInteraction", "/variant/consentInteraction"]
  };
}

export const studies: Study[] = [
  banner("bbc.com", "2026-12-02", "158.0.8127.18", 311255, 1, 8, 40),
  banner("theguardian.com", "2026-11-22", "158.0.8127.18", 245938, 0, 0, 40),
  banner("youtube.com", "2026-10-27", "153.0.8010.12", 127380, 0, 0, 2, "Playback was not tested.", true),
  banner("cnn.com", "2026-10-31", "153.0.8010.12", 142190, 7, 10, null, "The test found no accept button.", true),
  banner("nytimes.com", "2026-11-27", "158.0.8127.18", 279300, 5, null, null, "Neither button was found in the detailed trial rows.", true),
  banner("amazon.com", "2026-12-04", "158.0.8127.18", 330564, 39, null, null, "No banner appeared in the test."),
  banner("my.clevelandclinic.org", "2026-12-02", "158.0.8127.18", 316099, 4, null, null,
    "No banner appeared. This homepage test did not open a health article."),
  { ...mozilla, id: "saved-mozilla", action: "consent", title: "Saving an analytics refusal and reopening settings",
    locator: "Controls · analytics-off · rounds 1 and 2",
    rows: ["/profiles/3/visits/0", "/profiles/3/visits/1", "/profiles/22/visits/0", "/profiles/22/visits/1"],
    scope: "Two US trials of Mozilla’s analytics setting. The test saved an analytics refusal. It did not compare two banner choices.",
    finding: "In both trials later scroll requests in the open document still carried the earlier cookie to a Mozilla host. The refusal persisted on reopening and the same analytics collection did not recur there.",
    limit: "No conclusion about forwarding to Google, other services, deletion, Firefox or legal compliance." },
  { ...mozilla, id: "signals-mozilla", action: "gpc", title: "The full signal and the header alone",
    locator: "Controls · default, gpc and gpc-header · two rounds",
    rows: [0, 25, 1, 24, 10, 15].map(i => "/profiles/" + i),
    scope: "US homepage and VPN page in fresh profiles. Two rounds with reversed order.",
    finding: "On each page both default trials and both header-only trials recorded an analytics page view. Neither trial with the header and page property recorded one. On the VPN page the account and payment service requests still occurred.",
    limit: "Selected request types only. A signal comparison cannot establish causation or how every service handled the signal." },
  ...index.archivedChoices.map(earlierChoice),
  searchStudy("duckduckgo.com", "Clicking a sponsored result sent a request with the search query to a DuckDuckGo host. The researchers also observed Bing redirects. This does not show that Google received the search."),
  searchStudy("startpage.com", "The researchers observed redirects through Google sites after sponsored clicks."),
  searchStudy("qwant.com", "The researchers observed Bing sites in the redirect paths after sponsored clicks."),
  searchStudy("google.com", "The researchers observed Google-operated intermediaries after sponsored clicks."),
  { domain: "wikipedia.org", id: "articles-wikipedia", action: "article", title: "Article titles in Wikimedia’s logs",
    kind: "external", coverage: "observed", publisher: "Piccardi et al. · ACM Transactions on the Web",
    measured: "2021-03", published: "2023-03", source: "https://dlab.epfl.ch/people/west/pub/Piccardi-Gerlach-Arora-West_TWEB-23.pdf#page=5",
    locator: "Section 3.1 · Pageloads",
    scope: "English Wikipedia article loads, March 1–28, 2021. The analysis excluded signed-in readers, editors and main-page loads.",
    finding: "Researchers working with Wikimedia server logs analyzed records that included the article title and time of the request.",
    limit: "The study did not test a workplace network, a managed browser, third-party requests or current retention." },
  { domain: "webmd.com", id: "article-webmd", action: "article", title: "A health information article",
    kind: "external", coverage: "observed", publisher: "Timothy Libert · Health Communication",
    measured: "2014-03", published: "2015", source: "https://timlibert.me/pdf/Libert-2015-Health_Privacy_on_Web.pdf",
    locator: "Methods · WebMD comparison of webXray with Ghostery",
    scope: "One public article in a historical instrument comparison.",
    finding: "The page initiated requests to 13 outside domains. A separate list-based check identified four trackers.",
    limit: "Those counts use different units. Requests do not confirm delivery of the page topic, a reader’s identity or current practice." },
  gamePage("abcya.com", 9), gamePage("coolmathgames.com", 147), gamePage("armorgames.com", 158.5),
  gamePage("kizi.com", 3), gamePage("y8.com", 1), gamePage("itch.io", 1), gamePage("friv.com", 1),
  { domain: "quickdraw.withgoogle.com", id: "game-quick-draw", action: "game", title: "What the game kept about drawings",
    kind: "external", coverage: "observed", publisher: "Google Creative Lab", measured: null,
    source: "https://github.com/googlecreativelab/quickdraw-dataset", locator: "Quick Draw Dataset · Raw data format",
    scope: "Published collection of drawings contributed by players of Quick, Draw! The record covers gameplay. It contains no traffic log.",
    finding: "For each drawing the raw dataset includes the drawing strokes, creation time, country code, prompt and whether the game recognized it.",
    limit: "The dataset does not identify which requests carried these fields or establish how the game handles a new session." },
  formStudy("usatoday.com", "taboola.com", "a hash of the test email"),
  formStudy("businessinsider.com", "taboola.com", "a hash of the test email"),
  formStudy("healthline.com", "zenaps.com", "a salted hash of the test email"),
  formStudy("foxnews.com", "rlcdn.com", "hashes of the test email"),
  formStudy("theverge.com", "rlcdn.com", "hashes of the test email"),
  { domain: "pbskids.org", id: "game-prankster-planet", action: "game", title: "Prankster Planet in a school study",
    kind: "external", coverage: "partial", publisher: "WestEd · Evaluation of The Electric Company Summer Learning Program",
    source: "https://files.eric.ed.gov/fulltext/ED533408.pdf#page=26", locator: "Prankster Planet Usage Data · pp. 21–22",
    measured: null, published: "2011-10", scope: "Historical education study with a research login. The study missed some sessions.",
    finding: "The evaluation used Google Analytics to measure play time and recorded activity such as entering and completing levels.",
    limit: "This old, signed-in study cannot establish how any current game works, especially when signed out." },
  { domain: "pbskids.org", id: "games-pbskids", action: "game", title: "What the game policy covers",
    kind: "statement", coverage: "context", publisher: "PBS Kids", source: "https://pbskids.org/privacy",
    locator: "Information about use of the services", measured: null, published: "2020-05-12",
    scope: "Operator disclosure covering multiple services.",
    finding: "PBS describes possible collection of scores and game activity. This is a disclosure only.",
    limit: "The homepage visit did not play a game. Individual games, sign-in state and child profiling remain untested." },
  { domain: "youtube.com", id: "video-recommendations", action: "video", title: "Signed-out viewing and recommendations",
    kind: "external", coverage: "partial", publisher: "Hosseinmardi et al. · PNAS", measured: null, published: "2024-02",
    source: "https://pmc.ncbi.nlm.nih.gov/articles/PMC10895271/pdf/#page=7", locator: "Materials and Methods · Designing Bots",
    scope: "Preliminary comparison of logged-in and logged-out browsers. The main experiments used accounts.",
    finding: "Researchers reported that recommendations reflected viewing history differently when signed out and described personalization through browser cookies.",
    limit: "This test of recommendations cannot identify a viewer, establish retention or reveal every record held by YouTube." },
  { domain: "youtube.com", id: "video-youtube", action: "video", title: "Watch history while signed out",
    kind: "statement", coverage: "context", publisher: "YouTube Help", measured: null,
    source: "https://support.google.com/youtube/answer/95725?hl=en", locator: "Signed-out history controls",
    scope: "Operator instructions for a computer browser.",
    finding: "YouTube describes controls to pause or clear watch history while signed out.",
    limit: "This is documentation only. Neither a public homepage visit nor a history control measures server retention or identity matching during playback." },
  shoppingStudy("kroger.com", "The investigators reported a product view signal to Google and Nextdoor. The cart action prompted requests to Meta, Bing, Twitter, Snapchat and Pinterest."),
  shoppingStudy("walmart.com", "The investigators reported a product view signal to Google’s ad service and a separate cart signal to Pinterest."),
  { domain: "target.com", id: "shopping-target", action: "shopping", title: "Product browsing and advertising",
    kind: "statement", coverage: "context", publisher: "Target", measured: null,
    source: "https://www.target.com/c/target-privacy-policy/-/N-4sr7p", locator: "Linking and Merging Data · Interest-Based Advertising",
    scope: "Operator disclosure about browsing, shopping and advertising.",
    finding: "Target describes advertising based on browsing and shopping as well as possible links across devices.",
    limit: "No specific product, ad or account was tested. This policy cannot explain why someone saw an ad." },
  { domain: "etsy.com", id: "pages-etsy", action: "visit", title: "Facebook signals across Etsy pages",
    kind: "external", coverage: "partial", publisher: "Ghostery WhoTracks.Me", measured: null,
    source: "https://www.ghostery.com/whotracksme/websites/etsy.com", locator: "Tracker list · frequency on domain subpages",
    scope: "Rolling observations across pages. No fixed measurement date supplied.",
    finding: "Ghostery lists Facebook among detections on Etsy pages.",
    limit: "This does not isolate the homepage or establish which requests received responses, what data was sent, or anyone’s exposure." },
  { domain: "tiktok.com", id: "pages-tiktok", action: "visit", title: "Analytics on the website",
    kind: "external", coverage: "partial", publisher: "Ghostery WhoTracks.Me", measured: null,
    source: "https://www.ghostery.com/whotracksme/websites/tiktok.com", locator: "Tracker list · frequency on domain subpages",
    scope: "Rolling website observations. No fixed measurement date supplied.",
    finding: "Ghostery identified TikTok Analytics on website page loads.",
    limit: "No matched app comparison, signed-out test or measurement of the same person across devices." }
];

export function studiesFor(domain: string, action?: Action) {
  return studies.filter(s => sameWebsiteName(domain, s.domain) && (!action || s.action === action));
}

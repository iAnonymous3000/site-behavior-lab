/** Reviewed public examples. A statement and a recorded observation can
 * have different dates. The encoder, website and agent use the same cards.
 * Never fill this list from a submitted domain, URL or user file. */
export type EvidenceQuestion = {
  id: string; question: string; answer: string; observation: string;
  limit: string; next: string; rows: string[];
  passage?: { source: string; title: string; text: string; location: string };
};
export type PublicCase = {
  slug: string; domain: string; title: string; scope: string; operator: string;
  measured: string; reviewed: string; source: string; sha256: string; revision: string;
  reportId?: string; questions: EvidenceQuestion[];
  reading: { title: string; url: string }[]; reply: string;
};
export const revision = "428fb9a9130b360108ce1e53db4ebf87a5c89d58";
export const ledger = "https://sitebehavior.org/corrections/";
export const reviewPath = (item: PublicCase) => "/investigate/cases/" + item.slug + "/";
export const sourceAt = (commit: string, file: string) =>
  "https://github.com/iAnonymous3000/site-behavior-lab/blob/" + commit + "/" + file;
const cdc = "20261219-48409f498a79a5c9b2f1eb91688c86cc";
const medicare = "20261219-dbda4331497899cc9de96dee66309062";
const reviewed = "2026-12-20";
const reply = "No operator response is included in this edition.";
const cdcTools = "https://www.cdc.gov/other/third-party-pages.html";
const cdcCookies = "https://www.cdc.gov/other/cookies.html";
const cmsPolicy = "https://www.medicare.gov/privacy-policy";

export const cases: PublicCase[] = [
  {
    slug: "cdc", domain: "cdc.gov", operator: "Centers for Disease Control and Prevention",
    title: "When a separate vendor list changes the answer",
    scope: "One desktop baseline at www.cdc.gov/index.html. Global Privacy Control and simulated blocking were off. No cookie choice was made.",
    reportId: cdc, source: sourceAt(revision, "public/v3/reports/" + cdc + ".json"),
    sha256: "7465eb15ef8398ffe935f303ee4dc96b95e02629357a93f110c546864fa82964",
    measured: "2026-12-19T09:42:54.267Z", reviewed, revision, reply,
    questions: [
      {
        id: "cdc-disclosure", question: "Does CDC name Google Analytics?",
        answer: "Yes. The main notice links to a separate list that names Google Analytics.",
        observation: "The automatic check of the main notice found no matching name. A separate document review followed CDC’s link to its list of third-party tools. Requests 49 and 52 went to www.google-analytics.com.",
        passage: { source: cdcTools, title: "CDC · Third-Party Tools and Sites", text: "Google Analytics", location: "Provider list" },
        limit: "The documents were checked a day after the visit. A name in a list says little about the data, the destination account or whether a choice works.",
        next: "Which fields go to each analytics account, and which of them stop when performance cookies are disabled?",
        rows: ["/leadArm/policy", "/leadArm/network/48", "/leadArm/network/51"]
      }, {
        id: "cdc-before-scroll", question: "Was there a collection request before the scroll?",
        answer: "Yes. The scanner recorded the first Google Analytics POST during page load, before scrolling.",
        observation: "Request 49 to www.google-analytics.com/g/collect is marked passive load. Request 52 is marked scroll interaction. Both returned HTTP 204.",
        limit: "This scanner used different clock origins for requests and phases. The exact gap is unknown. A timer could also explain the second request. A response cannot tell us what was logged.",
        next: "Which events are configured to fire on initial load, and which need user interaction?",
        rows: ["/leadArm/network/48", "/leadArm/phases/2", "/leadArm/network/51"]
      }, {
        id: "cdc-tag", question: "Was there a separate Tag Manager container?",
        answer: "The hostname alone cannot establish that. The observed request used the Google tag path.",
        observation: "CDC’s Universal-Federated-Analytics-Min.js appeared at 487 ms (#42). Chromium linked the Google tag request at 600 ms (#47, /gtag/js) to that script. The tag appears in the call stack for #49.",
        limit: "The federal Digital Analytics Program uses Google Analytics 360. This chain is consistent with that setup, but cannot identify the account behind each event or exclude a separate container elsewhere.",
        next: "Which destinations does the Google tag serve, and is a separate /gtm.js container configured?",
        rows: ["/leadArm/network/41", "/leadArm/network/46", "/leadArm/network/48/initiator"]
      }, {
        id: "cdc-lifetime", question: "Did Google retain someone’s data for 400 days?",
        answer: "The visit cannot answer that. The 400 days refer to browser cookie lifetime.",
        observation: "Two first-party cookies with Analytics-style names had about 400 days remaining. The scanner could not identify their setters.",
        limit: "Cookies can be renewed or deleted. A browser expiration cannot establish who wrote the cookie, whether a person was identified or how long a server keeps records.",
        next: "What server retention settings and deletion schedules applied to analytics events on the measurement date?",
        rows: ["/leadArm/cookies/9", "/leadArm/cookies/10"]
      }, {
        id: "cdc-choice", question: "Did the test verify a Privacy Manager opt-out?",
        answer: "No. This recording observed the page without saving a choice.",
        observation: "The browser received analytics responses. CDC’s separate cookie page discusses a Privacy Manager and protection against loading third-party tools.",
        passage: { source: cdcCookies, title: "CDC · Cookies", text: "prevents third-party tools from loading regardless of your cookie settings", location: "Privacy Manager" },
        limit: "The baseline cannot establish the manager’s state, which tools are covered or what happens after a saved refusal. An agency may classify a service as necessary.",
        next: "Which tools does this protection cover? With permission, save a refusal, check the stored state, then compare script loads in the open page and a new document.",
        rows: ["/leadArm/conditions", "/leadArm/consent/interaction", "/leadArm/network/48"]
      }
    ],
    reading: [
      { title: "CDC main privacy notice", url: "https://www.cdc.gov/other/privacy.html" },
      { title: "CDC third-party list", url: cdcTools }, { title: "CDC cookies", url: cdcCookies },
      { title: "Google tag configurations", url: "https://developers.google.com/tag-platform/devguides/existing" },
      { title: "Federal Digital Analytics Program", url: "https://digital.gov/guides/dap/" },
      { title: "Program terms", url: "https://digital.gov/guides/dap/gsa-dap-terms-of-service" }
    ]
  }, {
    slug: "medicare", domain: "medicare.gov", operator: "Centers for Medicare & Medicaid Services",
    title: "The privacy signal this visit did not test",
    scope: "One desktop baseline at www.medicare.gov/ and two separate comparisons. The baseline missed some worker traffic.",
    reportId: medicare, source: sourceAt(revision, "public/v3/reports/" + medicare + ".json"),
    sha256: "24a28be233a011413e7d02970d416d0e3025756c0deae503d6c7dceb2995cc6c",
    measured: "2026-12-19T09:43:14.100Z", reviewed, revision, reply,
    questions: [
      {
        id: "medicare-dnt", question: "Did Medicare load ad tools despite Do Not Track?",
        answer: "This comparison did not test Do Not Track. The policy question is still open.",
        observation: "The baseline recorded a Google Ads request. Its scanner could supply the label “Remarketing” when no event was named. Request 137 to googleads.g.doubleclick.net returned HTTP 200. The two comparison visits used simulated blocking and Global Privacy Control.",
        passage: { source: cmsPolicy, title: "Medicare · Privacy policy", location: "Do Not Track",
          text: "If “Do Not Track” is set before a device visits Medicare.gov, third-party conversion tracking and retargeting tools won’t load on the website." },
        limit: "The policy review and recording are a day apart. Global Privacy Control and Do Not Track are different signals. The request does not establish retargeting or how a script ran.",
        next: "With permission, confirm DNT on the first navigation and in the browser. Require a default visit where the same tool responds. Reverse order, repeat and examine event delivery separately.",
        rows: ["/leadArm/beacons/4", "/leadArm/network/136", "/comparisonArms/0/conditions", "/comparisonArms/1/conditions"]
      }, {
        id: "medicare-coverage", question: "Can the report rule out more advertising requests?",
        answer: "No. The network recording was partial.",
        observation: "Worker requests were outside part of the capture. The positive observation at request 137 still matters.",
        limit: "A missing request may mean a gap, a different path or no activity at all. The observed count is a lower bound.",
        next: "Which services can send requests from workers? Include their records or use a capture that covers those contexts before making an absence claim.",
        rows: ["/leadArm/probes/network", "/leadArm/network/136"]
      }
    ],
    reading: [{ title: "Medicare privacy policy", url: cmsPolicy }]
  }, {
    slug: "mozilla", domain: "mozilla.org", operator: "Mozilla",
    title: "What happened after Analytics was declined?",
    scope: "Two primary Analytics refusals from the published 90-visit investigation. Each fresh browser profile kept its own cookies across documents.",
    source: "https://sitebehavior.org/investigate/mozilla/controls.json",
    sha256: "0d4772b71526bd5f9f9b9d203a4019958d46ee13d52b7d115ca3e209872ba357",
    measured: "2026-12-20T04:10:21.246Z", reviewed, revision, reply,
    questions: [
      {
        id: "mozilla-cookie", question: "Did the earlier cookie travel after refusal?",
        answer: "Yes. In both primary trials the still-open page sent the earlier cookie with a different event client ID.",
        observation: "After confirmation and a six-second wait, scroll requests carried the earlier _ga cookie and the refusal. In each profile, request 33 used alias 1 for both fields. Request 38 used cookie alias 1 and event alias 2.",
        limit: "A browser can automatically attach a cookie. Aliases can only be compared within a single profile. The requests cannot show how the receiver used the values.",
        next: "Does the receiving service discard the earlier cookie before it logs or forwards an event with a refusal?",
        rows: ["/profiles/3/visits/0/requests/2", "/profiles/3/visits/0/requests/5", "/profiles/22/visits/0/requests/2", "/profiles/22/visits/0/requests/5"]
      }, {
        id: "mozilla-reopen", question: "Did that repeat on reopening?",
        answer: "Neither reopened settings page produced a matching collection response.",
        observation: "The saved Analytics refusal was read back on both new documents. Both contained the document request only in the retained request list.",
        limit: "Two short observation windows cannot exclude other formats, later activity or behavior on other pages.",
        next: "What causes the open page and a fresh document to behave differently? Check whether a loaded script re-reads the updated setting.",
        rows: ["/profiles/3/visits/1", "/profiles/22/visits/1"]
      }, {
        id: "mozilla-onward", question: "Did Mozilla forward that cookie to Google?",
        answer: "Forwarding remains unknown. The observed destination was gtm.mozilla.org.",
        observation: "That Mozilla hostname returned HTTP 200 to the later scroll requests. The browser could see the first destination.",
        limit: "A response from a same-site endpoint cannot tell us which company processed the request or what happened downstream.",
        next: "Which fields, if any, does the receiving service send onward after a refusal? Ask for the effective rules and a synthetic example.",
        rows: ["/profiles/3/visits/0/requests/5", "/profiles/22/visits/0/requests/5"]
      }
    ],
    reading: [{ title: "Public 90-visit study and verification files", url: "https://sitebehavior.org/investigate/mozilla/" }]
  }
];

export function reviewedCase(domain: string) {
  return cases.find(c => c.domain === domain || "www." + c.domain === domain);
}

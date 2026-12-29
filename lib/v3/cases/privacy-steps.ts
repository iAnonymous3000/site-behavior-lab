/** Reviewed advice, never a measurement. The goal is the whole public input.
 * Keep these records out of the visit index, measurement totals and scanner. */
export const stepsReviewed = "2026-12-29";
export const stepsPath = "/investigate/privacy-steps/";

const cookies = { title: "Chrome · Remove one site’s data", url: "https://support.google.com/chrome/answer/95647?hl=en&co=GENIE.Platform%3DDesktop" };
const privateMode = { title: "Chrome · Incognito limits", url: "https://support.google.com/chrome/answer/95464?co=GENIE.Platform%3DDesktop&hl=en" };
const profiles = { title: "Chrome · Separate profiles", url: "https://support.google.com/chrome/answer/2364824?hl=en&co=GENIE.Platform%3DDesktop" };
const permissions = { title: "Chrome · Site permissions", url: "https://support.google.com/chrome/answer/114662?co=GENIE.Platform%3DDesktop&hl=en" };
const tracking = { title: "FTC · Tracking and privacy controls", url: "https://consumer.ftc.gov/articles/how-websites-and-apps-collect-and-use-your-information" };
const protection = { title: "Firefox · Tracking protection and exceptions", url: "https://support.mozilla.org/en-US/kb/enhanced-tracking-protection-firefox-desktop" };
const choices = { title: "AdChoices · How browser opt-outs work", url: "https://youradchoices.com/choices-faq" };

const steps = {
  shared_history: {
    title: "Remove one visit from history",
    risk: "Clearing cookies can sign other people out while leaving the page title in history.",
    first: "In your own profile, check which devices sync history. Open History, find the page and remove only your entry.",
    check: "Search History again. Check recently closed tabs and your account’s recent items. A synced deletion can affect your other devices.",
    limit: "A private window helps with future visits if you close all private windows. It cannot undo an earlier visit or stop ads already selected.",
    sources: [{ title: "Chrome · Delete a history entry", url: "https://support.google.com/chrome/answer/95589?hl=en&co=GENIE.Platform%3DDesktop" }, privateMode, cookies]
  },
  repeat_ads: {
    title: "Limit ads for a product you viewed",
    risk: "An ad alone cannot tell you who shared what. Wiping a shared browser can erase other people’s settings and saved opt-outs.",
    first: "Use the ad menu to hide or block the ad or advertiser if available. Close shopping tabs and check recent items in your own store account. If the page title matters, check history sync and remove only your visit.",
    check: "Review ad preferences in the account and browser that showed the ad. If you clear cookies, recheck any cookie-based opt-out afterward. Keep tracking protection on.",
    limit: "An ad explanation gives only a few clues. A shared account or inferred interests can also matter. No setting guarantees the ad disappears everywhere. Keep screenshots private.",
    sources: [{ title: "Google · Block an ad", url: "https://support.google.com/My-Ad-Center-Help/answer/12155764?hl=en" }, { title: "Meta · Ad explanations", url: "https://about.fb.com/news/2023/02/increasing-our-ads-transparency/" }, choices]
  },
  site_reset: {
    title: "Reset a single site",
    risk: "A site may keep a setting in local storage or in your account. Deleting all cookies can leave the problem intact and sign you out elsewhere.",
    first: "Try the site’s own setting first. Check for unsaved work, progress and opt-outs. If a reset is still needed, search browser settings for site data, find the site and remove only its data.",
    check: "Reopen the site. Reapply lost privacy choices. If the setting returns after sign-in, check the account and system theme before deleting anything else.",
    limit: "History, site storage and records held by the service are separate. Check what the browser groups together before you confirm.",
    sources: [cookies, { title: "Chrome · What clearing removes", url: "https://support.google.com/chrome/answer/2392709?co=GENIE.Platform%3DDesktop&hl=en" }]
  },
  cookie_choice: {
    title: "Keep a cookie refusal in place",
    risk: "Rejecting optional cookies can reduce tracking. It cannot stop every request. Deleting site data or closing a private session can discard the choice.",
    first: "Reject optional uses and save. Leave browser protections on. Avoid clearing the saved choice just to get rid of old analytics cookies.",
    check: "Close and reopen the page in the same browser profile. Reopen privacy settings and check the optional switches. If the choice is missing, save it again and check for automatic clearing.",
    limit: "A repeated prompt alone does not prove the site ignored you. A saved switch or an old cookie alone cannot establish what was sent.",
    sources: [cookies, privateMode, choices]
  },
  game_progress: {
    title: "Protect a child’s saved game",
    risk: "Signing out does not prevent all collection. Clearing site data or closing a private session can lose progress saved only in that browser.",
    first: "Keep tracking protection on and deny unnecessary permissions. If progress matters, try a separate browser profile that keeps its data between visits, where available.",
    check: "Before relying on a save, try an unimportant level, close the game and reopen it in the same profile. Check the game’s save or export options before a reset.",
    limit: "A profile separates browser data but anyone with device access may be able to open it. Deleting a local save cannot recall data already sent.",
    sources: [profiles, privateMode, permissions]
  },
  private_reading: {
    title: "Read a sensitive page more privately",
    risk: "An article’s title or address can reveal the topic. A homepage test cannot show who received a particular article or identify a reader.",
    first: "Before opening it, use a personal, unmanaged device on a personal connection outside any work VPN. Turn on tracking protection and avoid signing in.",
    check: "Check whether the browser is managed. Keep sensitive addresses and network logs private. For local history, use a private window and close all private windows afterward.",
    limit: "The site can still receive the page request. Private browsing cannot hide activity from device monitoring or guarantee that embedded services learn nothing.",
    sources: [privateMode, { title: "Chrome · Check who manages the browser", url: "https://support.google.com/chrome/answer/9281740?hl=en" },
      { title: "FTC and HHS · Health site tracking risks", url: "https://www.ftc.gov/news-events/news/press-releases/2023/07/ftc-hhs-warn-hospital-systems-telehealth-providers-about-privacy-security-risks-online-tracking" }]
  },
  search_text: {
    title: "Check where your typing goes",
    risk: "Text can leave a browser before you press Enter. A website’s search box and the browser’s address bar can send text to different places.",
    first: "Check the address bar’s default search engine. In desktop Chrome, turn off Improve search suggestions to stop sending typed text for those suggestions. Use basic spell check for local spelling suggestions.",
    check: "Check the actual box you plan to use. A site can run its own suggestions. Avoid typing private details just to test it.",
    limit: "A search, a sponsored click and a later page load are separate events. Contact with another service on a result page does not establish that it received the query.",
    sources: [{ title: "Chrome · Address bar suggestions", url: "https://support.google.com/chrome/answer/13730681?hl=en&co=GENIE.Platform%3DDesktop" },
      { title: "Chrome · Basic and enhanced spell check", url: "https://support.google.com/chrome/answer/12027911?hl=en" }]
  },
  broken_page: {
    title: "Fix a video or lesson that will not load",
    risk: "Turning off protection everywhere exposes unrelated browsing. A playback failure alone does not identify the cause.",
    first: "Keep protection on and try the actual task, including playback and saving progress. Check the connection and browser version. On a managed device, ask the administrator before changing a setting.",
    check: "On your own device, try a temporary exception only for the trusted site that failed. Reload and retest the same task, then restore protection and check again.",
    limit: "An exception can allow trackers on that site. Remove it if it did not help. A blocker cannot replace child safety settings.",
    sources: [protection, tracking]
  },
  app_or_web: {
    title: "Use a website instead of an app",
    risk: "Switching to the website does not stop tracking. It can avoid some app permissions, but the service can still see requests and account activity.",
    first: "Stay signed out where possible. Deny unnecessary site permissions such as location, camera and microphone. Keep tracker blocking enabled.",
    check: "Review the site’s permissions in the browser and the installed app’s permissions separately. Using the site does not revoke the app’s existing access.",
    limit: "Private browsing still lets the service observe activity during the session. Comparing actual collection requires comparable tests of both versions.",
    sources: [tracking, permissions, privateMode]
  },
  location: {
    title: "Get a forecast without precise location",
    risk: "A location permission can be broader than a forecast needs. Changing apps or permissions can also affect timely local warnings.",
    first: "Try a nearby city or general area instead of granting precise or background location. Confirm the forecast covers the right area.",
    check: "Before removing an app, check which alerts you rely on and keep a working warning channel. In the US, check Wireless Emergency Alerts and local warning options.",
    limit: "A forecast bookmark cannot replace push warnings. Emergency alerts cover selected threats. The website can still see a network address and the area you enter.",
    sources: [permissions, { title: "NWS · Local forecasts", url: "https://www.weather.gov/" },
      { title: "NWS · Wireless Emergency Alerts", url: "https://www.weather.gov/wrn/wea" }]
  },
  share_logs: {
    title: "Get help without sharing a private log",
    risk: "A network log can contain account details, page addresses, form data and cookies. Even a sanitized export may retain revealing URLs or content.",
    first: "Keep raw logs, full URLs and screenshots on your device. Describe the symptom and the type of request in words. Use a made-up example if needed.",
    check: "Review your description locally. Leave out private domains, paths, search terms, personal identifiers, headers and values. If unsure, leave the detail out.",
    limit: "Removing a few sensitive headers cannot make a recording safe to post. A list of hosts alone cannot prove what was shared.",
    sources: [{ title: "Chrome DevTools · Sanitized network exports", url: "https://developer.chrome.com/docs/devtools/network/reference/" }]
  }
};

export type PrivacyGoal = keyof typeof steps;
export const privacyGoals = Object.keys(steps) as PrivacyGoal[];

export function privacyStep(goal: PrivacyGoal) {
  return { kind: "guidance" as const, goal, ...steps[goal], reviewed: stepsReviewed,
    url: "https://sitebehavior.org" + stepsPath + "#" + goal };
}

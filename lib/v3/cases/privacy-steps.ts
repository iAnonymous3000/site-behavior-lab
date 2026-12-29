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
const deletion = { title: "Chrome · What clearing removes", url: "https://support.google.com/chrome/answer/2392709?co=GENIE.Platform%3DDesktop&hl=en" };

const steps = {
  shared_history: {
    title: "Remove one visit from history",
    risk: "Deleting cookies leaves page titles in history. Clearing even one hour of browsing data can remove other people’s visits and preferences.",
    checklist: ["Check which devices sync history.", "Remove only your visit. Leave cookies alone.", "Check History, recent tabs and account activity separately."],
    first: "In your own profile, check which devices sync history. Open History, find the page and remove only your entry.",
    check: "Search History again. Check recently closed tabs and your account’s recent items. A synced deletion can affect your other devices.",
    limit: "A private window helps with future visits if you close all private windows. It cannot undo an earlier visit or stop ads already selected.",
    sources: [{ title: "Chrome · Delete a history entry", url: "https://support.google.com/chrome/answer/95589?hl=en&co=GENIE.Platform%3DDesktop" }, privateMode, cookies]
  },
  repeat_ads: {
    title: "Limit ads for a product you viewed",
    risk: "Skip clearing browsing data. It can wipe other people’s settings and opt-outs while the ad keeps appearing. Keep the ad and its explanation private. No screenshot is needed.",
    checklist: ["Hide the ad from its menu. Keep screenshots private.", "For a visible title, remove only your history entry.", "Check your store account’s recent items and ad choices."],
    first: "Use the ad menu to hide or block the ad or advertiser if available. Close shopping tabs and check recent items in your own store account. To hide a page title, remove only your visit from history.",
    check: "Review ad preferences in the account and browser that showed the ad. If you already deleted cookies, recheck any cookie-based opt-out and set it again if missing.",
    limit: "An ad explanation can give clues but cannot prove a store shared a particular item. Shared accounts or inferred interests can also matter. Hiding one ad cannot stop every copy.",
    sources: [{ title: "Google · Block an ad", url: "https://support.google.com/My-Ad-Center-Help/answer/12155764?hl=en" }, { title: "Meta · Ad explanations", url: "https://about.fb.com/news/2023/02/increasing-our-ads-transparency/" }, choices, deletion]
  },
  keep_opt_out: {
    title: "Keep an advertising opt-out",
    risk: "You can leave cookies alone after opting out. Clearing them can remove a choice saved in this browser.",
    checklist: ["Leave a working opt-out in place.", "After clearing cookies, renew any missing choice.", "Reopen settings in the same profile to confirm."],
    first: "Reopen the privacy or ad settings in the same browser profile. If the opt-out still shows and you have no other reason to reset the site, stop here.",
    check: "If you already cleared data, set any missing opt-out again, then reopen the settings to confirm it stuck. Check other devices and account settings separately.",
    limit: "Blocking cookies can prevent some tools from saving a choice. Keep protections on. Check for account or browser signal options the site supports. A choice about ads cannot recall information already shared.",
    sources: [choices, cookies, tracking]
  },
  site_reset: {
    title: "Reset a single site",
    risk: "A site may keep a setting in local storage or in your account. Deleting all cookies can leave the problem intact and sign you out elsewhere.",
    checklist: ["Try the site setting and protect saved work first.", "Reset only that site’s data if needed. Keep history.", "Reopen the site and restore missing opt-outs."],
    first: "Try the site’s own setting first. Before a reset, save work, check game backups and note privacy choices. You may be signed out. If needed, find that site in the browser’s site data settings and remove only its data. Leave browsing history alone.",
    check: "Reopen the site. Reapply lost privacy choices. If the setting returns after sign-in, check the account and system theme before deleting anything else.",
    limit: "History, site storage and records held by the service are separate. Check what the browser groups together before you confirm.",
    sources: [cookies, deletion]
  },
  cookie_choice: {
    title: "Keep a cookie refusal in place",
    risk: "Rejecting optional cookies can reduce tracking. It cannot stop every request. Deleting site data or closing a private session can discard the choice.",
    checklist: ["Reject optional cookies and save.", "Reopen the page and check its privacy settings.", "If the choice is gone, save it again and check automatic clearing."],
    first: "Reject optional uses and save. Leave browser protections on. If the banner returns, decline again. Avoid erasing the saved choice just to remove old analytics cookies.",
    check: "Close and reopen the page in the same browser profile. Reopen privacy settings and check the optional switches. If the choice is missing, save it again and check for automatic clearing.",
    limit: "A repeated prompt alone does not prove the site ignored you. A saved switch or an old cookie alone cannot establish what was sent.",
    sources: [cookies, privateMode, choices]
  },
  game_progress: {
    title: "Protect a child’s saved game",
    risk: "Signing out does not prevent all collection. Clearing site data or closing a private session can lose progress saved only in that browser.",
    checklist: ["Keep the profile that holds existing progress.", "Play with tracking protection on.", "Save a test level and reopen it in the same profile."],
    first: "If progress matters, keep the profile with the existing save. For a new game use a separate, persistent profile if available. Keep tracking protection on and deny unnecessary permissions.",
    check: "Before relying on a save, try an unimportant level, close the game and reopen it in the same profile. Check the game’s save or export options before a reset.",
    limit: "A profile separates browser data but anyone with device access may be able to open it. Deleting a local save cannot recall data already sent.",
    sources: [profiles, privateMode, permissions]
  },
  private_reading: {
    title: "Read a sensitive page more privately",
    risk: "An article’s title or address can reveal the topic. Keep it and any screenshots private. A homepage test cannot show who received a particular article or identify a reader.",
    checklist: ["Use an unmanaged personal device off work networks and VPNs.", "Enable tracking protection before reading.", "Stay signed out and keep the address private."],
    first: "Before opening it, use a personal, unmanaged device on a personal connection outside any work VPN. Turn on tracking protection and avoid signing in.",
    check: "Check whether the browser is managed. Keep sensitive addresses and network logs private. For local history, use a private window and close all private windows afterward.",
    limit: "The site can still receive the page request. Private browsing cannot hide activity from device monitoring or guarantee that embedded services learn nothing.",
    sources: [privateMode, { title: "Chrome · Check who manages the browser", url: "https://support.google.com/chrome/answer/9281740?hl=en" },
      { title: "FTC and HHS · Health site tracking risks", url: "https://www.ftc.gov/news-events/news/press-releases/2023/07/ftc-hhs-warn-hospital-systems-telehealth-providers-about-privacy-security-risks-online-tracking" }]
  },
  search_text: {
    title: "Check where your typing goes",
    risk: "Text can leave a browser before you press Enter. A website’s search box and the browser’s address bar can send text to different places.",
    checklist: ["Check the address bar’s search provider.", "Turn off online suggestions and use local spell check.", "Check site suggestions separately using made-up words."],
    first: "Check the address bar’s default search engine. In desktop Chrome, turn off Improve search suggestions to stop sending typed text for those suggestions. Use basic spell check for local spelling suggestions.",
    check: "Check the actual box you plan to use. A site can run its own suggestions. Avoid typing private details just to test it.",
    limit: "A search, a sponsored click and a later page load are separate events. Contact with another service on a result page does not establish that it received the query.",
    sources: [{ title: "Chrome · Address bar suggestions", url: "https://support.google.com/chrome/answer/13730681?hl=en&co=GENIE.Platform%3DDesktop" },
      { title: "Chrome · Basic and enhanced spell check", url: "https://support.google.com/chrome/answer/12027911?hl=en" }]
  },
  broken_page: {
    title: "Fix a video or lesson that will not load",
    risk: "Turning off protection everywhere exposes unrelated browsing. A playback failure alone does not identify the cause.",
    checklist: ["Test playback and progress with protection on.", "If needed, try a temporary exception for that trusted site.", "Retry the lesson, then remove the exception."],
    first: "Keep protection on and try the actual task, including playback and saving progress. Check the connection and browser version. On a managed device, ask the administrator before changing a setting.",
    check: "On your own device, try a temporary exception only for the trusted site that failed. Reload and retest the same task, then restore protection and check again.",
    limit: "An exception can allow trackers on that site. Remove it if it did not help. A blocker cannot replace child safety settings.",
    sources: [protection, tracking]
  },
  app_or_web: {
    title: "Use a website instead of an app",
    risk: "Switching to the website does not stop tracking. It can reduce app access. The service can still see requests, viewing and account activity.",
    checklist: ["Stay signed out where possible.", "Block unnecessary site permissions.", "Check the installed app’s access separately."],
    first: "Stay signed out where possible. Deny unnecessary site permissions such as location, camera and microphone. Keep tracker blocking enabled.",
    check: "Review the site’s permissions in the browser and the installed app’s permissions separately. Using the site does not revoke the app’s existing access.",
    limit: "Private browsing still lets the service observe activity during the session. Comparing actual collection requires comparable tests of both versions.",
    sources: [tracking, permissions, privateMode]
  },
  location: {
    title: "Get a forecast without precise location",
    risk: "A location permission can be broader than a forecast needs. Changing apps or permissions can also affect timely local warnings.",
    checklist: ["Keep a working warning channel.", "Try a city instead of precise location.", "Check the area covered before removing an app."],
    first: "Try a nearby city or general area instead of granting precise or background location. Confirm the forecast covers the right area.",
    check: "Before removing an app, check which alerts you rely on and keep a working warning channel. In the US, check Wireless Emergency Alerts and local warning options.",
    limit: "A forecast bookmark cannot replace push warnings. Emergency alerts cover selected threats. The website can still see a network address and the area you enter.",
    sources: [permissions, { title: "NWS · Local forecasts", url: "https://www.weather.gov/" },
      { title: "NWS · Wireless Emergency Alerts", url: "https://www.weather.gov/wrn/wea" }]
  },
  share_logs: {
    title: "Get help without sharing a private log",
    risk: "Do not upload a screenshot or network log for a public diagnosis. A log can contain account details, page addresses, form data and cookies. Even a sanitized export may retain revealing content.",
    checklist: ["Keep the file and screenshots on your device.", "Describe the symptom with a made-up example.", "Leave out addresses, account details and values."],
    first: "Keep raw logs, full URLs and screenshots on your device. Describe the symptom and the type of request in words. Use a made-up example if needed.",
    check: "Review your description locally. Leave out private domains, paths, search terms, personal identifiers, headers and values. If unsure, leave the detail out.",
    limit: "Removing a few sensitive headers cannot make a recording safe to post. A list of hosts alone cannot prove what was shared.",
    sources: [{ title: "Chrome DevTools · Sanitized network exports", url: "https://developer.chrome.com/docs/devtools/network/reference/" }]
  }
};

export type PrivacyGoal = keyof typeof steps;
export const privacyGoals = Object.keys(steps) as PrivacyGoal[];

export function privacyStep(goal: PrivacyGoal) {
  return { kind: "guidance" as const, goal, id: "guide-" + goal, ...steps[goal], reviewed: stepsReviewed,
    url: "https://sitebehavior.org" + stepsPath + "#" + goal };
}

// Match tasks separately from the evidence. Never return the query
// or turn advice into evidence of how any particular website behaves.
const topics: Record<PrivacyGoal, RegExp> = {
  shared_history: /\b((?:browsing|browser|page) history|history (?:entry|items?|titles?|sync)|page title|recently closed|hide (?:a )?visit)\b/,
  repeat_ads: /\b(retargeting|remarketing|targeted ads|personalized ads|repeat(?:ed)? ads|ads after shopping|ad (?:privacy|preferences|explanation)|(?:hide|block|seeing|limit|stop) (?:an? |the )?ads?)\b/,
  keep_opt_out: /\b(opt(?:ed)? ?outs?|ad choices|adchoices)\b/,
  site_reset: /\b(dark mode|reset (?:a |one |this )?site|site data|local storage|saved settings)\b/,
  cookie_choice: /\b((?:reject(?:ing|ed)?|declin(?:e|ed|ing)|turn(?:ed|ing)? down|refus(?:e|ed|ing)) (?:all |optional )?cookies|cookie (?:banners?|prompts?|choices?|consent|refusal|rejection|preferences?)|consent (?:banner|preference))\b/,
  game_progress: /\b(saved? games?|game (?:saves?|data|progress)|browser games?|play(?:ing)? games?|saved progress|gameplay)\b/,
  private_reading: /\b(private reading|(?:sensitive|medical|health) (?:pages?|articles?|topics?|sites?)|read(?:ing)? (?:an? )?article|work (?:device|computer|network)|employer monitoring)\b/,
  search_text: /\b(typed text|typing|before (?:enter|submission|submitting)|address bar|auto ?complete|search (?:box|suggestions)|spell ?check)\b/,
  broken_page: /\b((?:broken|blocked|blocking|school|homework|lesson) (?:player|lesson|videos?)|(?:video|lesson) (?:playback|blocked|won t (?:play|load)|stopped working)|blocker (?:breaks|broke)|ad blocker (?:for|on) (?:school|lessons?))\b/,
  app_or_web: /\b(app (?:vs|versus|or|instead of) (?:the )?(?:web|website|browser)|(?:browser|web|website) (?:vs|versus|or|instead of) (?:an? |the )?app|app (?:permissions|tracking))\b/,
  location: /\b(precise location|background location|location permissions?|weather (?:apps?|alerts?|forecast)|forecast location)\b/,
  share_logs: /\b((?:share|send|post|upload) (?:a |my )?(?:screenshots?|har|browser history)|(?:ad|network) screenshots?|network (?:logs?|capture)|har (?:file|export|upload))\b/
};

export function matchingGoals(terms: string, siteScoped: boolean) {
  const phrase = terms.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const found = new Set(privacyGoals.filter(goal => topics[goal].test(phrase)));
  if (found.has("keep_opt_out")) {
    const analytics = /\banalytics\b/.test(phrase);
    if (analytics) found.add("cookie_choice");
    if ((analytics || /\b(newsletters?|emails?|mailing list)\b/.test(phrase)) &&
        !/\b(ads?|advertising|adchoices)\b/.test(phrase)) found.delete("keep_opt_out");
  }
  // A broad cleanup question is not a request to reset a particular site.
  // Preserve both kinds of choice unless a more specific task was given.
  if (!found.size && /\b((?:clear(?:ing)?|delet(?:e|ing)|remov(?:e|ing)) (?:my |all )?(?:cookies|brows(?:er|ing) data)|cookie deletion)\b/.test(phrase)) {
    found.add("keep_opt_out");
    found.add("cookie_choice");
  }
  if (!found.size && siteScoped && /\barticles?\b/.test(phrase)) found.add("private_reading");
  // Prioritize risks that would be hard to undo when two tasks overlap.
  const first: PrivacyGoal[] = ["share_logs", "keep_opt_out", "game_progress", "cookie_choice", "site_reset"];
  return [...new Set([...first, ...found])].filter(goal => found.has(goal)).slice(0, 2);
}

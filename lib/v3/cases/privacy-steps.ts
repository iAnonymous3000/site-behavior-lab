/** Reviewed advice, never a measurement. The goal is the whole public input.
 * Keep these records out of the visit index, measurement totals and scanner. */
export const stepsReviewed = "2026-12-29";
export const stepsPath = "/investigate/privacy-steps/";
export const privateHelp = "Keep screenshots, logs, cookie details and full addresses private. For help, describe only what changed in words.";

const cookies = { title: "Chrome · Remove one site’s data", url: "https://support.google.com/chrome/answer/95647?hl=en&co=GENIE.Platform%3DDesktop" };
const privateMode = { title: "Chrome · Incognito limits", url: "https://support.google.com/chrome/answer/95464?co=GENIE.Platform%3DDesktop&hl=en" };
const profiles = { title: "Chrome · Separate profiles", url: "https://support.google.com/chrome/answer/2364824?hl=en&co=GENIE.Platform%3DDesktop" };
const permissions = { title: "Chrome · Site permissions", url: "https://support.google.com/chrome/answer/114662?co=GENIE.Platform%3DDesktop&hl=en" };
const tracking = { title: "FTC · Tracking and privacy controls", url: "https://consumer.ftc.gov/articles/how-websites-and-apps-collect-and-use-your-information" };
const protection = { title: "Firefox · Tracking protection and exceptions", url: "https://support.mozilla.org/en-US/kb/enhanced-tracking-protection-firefox-desktop" };
const choices = { title: "AdChoices · How browser opt-outs work", url: "https://youradchoices.com/choices-faq" };
const deletion = { title: "Chrome · What clearing removes", url: "https://support.google.com/chrome/answer/2392709?co=GENIE.Platform%3DDesktop&hl=en" };

const oneVisit = "Check history sync first. Synced deletion can affect other devices. Stop if you need to keep the visit there. " +
  "In History, find the visit by date and time. Stop if only a group can be deleted or the selection is unclear. " +
  "Remove only the matching entry. Leave cookies, site data and other visits alone.";

const verifyVisit = "Search History again. Check that the entry for that date and time is gone and the other visits remain. " +
  "Check recently closed tabs separately.";

const steps = {
  shared_history: {
    title: "Remove one visit from history",
    risk: "Deleting cookies leaves page titles in history. Clearing even one hour of browsing data can remove other people’s visits and preferences.",
    checklist: ["Check history sync. Continue only if removal on synced devices is OK.", "Stop at a group. Delete only your visit. Leave cookies and other visits alone.", "Search History again by date and time. Check recently closed tabs separately."],
    finish: {
      question: "Is the entry for that date and time gone from History, with the other visits still there?",
      yes: "Stop clearing data. Check recent tabs and your own account separately.",
      no: "Stop before deleting more. Check the browser profile and synced devices. A wider wipe cannot restore lost visits.",
      example: "A title still appears in recent tabs after I removed it from History."
    },
    first: oneVisit,
    check: verifyVisit + " Synced devices and your account’s recent items may need separate checks.",
    limit: "A private window helps with future visits if you close all private windows. It cannot undo an earlier visit or stop ads already selected.",
    sources: [{ title: "Chrome · Delete a history entry", url: "https://support.google.com/chrome/answer/95589?hl=en&co=GENIE.Platform%3DDesktop" }, privateMode, cookies]
  },
  repeat_ads: {
    title: "Limit ads for a product you viewed",
    risk: "Skip clearing browsing data. You could erase other people’s settings and opt-outs while the ad keeps appearing.",
    checklist: ["Hide the ad from its menu if available. Keep screenshots private.", "Close the shopping tab. Leave history and cookies alone.", "Check your store account’s recent items and ad choices."],
    finish: {
      question: "Could you hide the ad and keep your existing ad choices?",
      yes: "Leave site data alone. Another copy of the ad could still appear.",
      no: "Review the ad platform’s controls and your own store preferences. If you cleared data, renew lost opt-outs and check them again.",
      example: "An ad repeats after I hide it. My ad preference still shows as off."
    },
    first: "Use the ad menu to hide or block the ad or advertiser if available. Keep the ad and its explanation private. No screenshot is needed. Check recent items in your own store account. Removing a history entry cannot undo an ad selection.",
    check: "Review ad preferences in the account and browser that showed the ad. If you already deleted cookies, recheck any cookie-based opt-out and set it again if missing.",
    limit: "An ad explanation can give clues but cannot prove a store shared a particular item. Shared accounts or inferred interests can also matter. Hiding one ad cannot stop every copy.",
    sources: [{ title: "Google · Block an ad", url: "https://support.google.com/My-Ad-Center-Help/answer/12155764?hl=en" }, { title: "Meta · Ad explanations", url: "https://about.fb.com/news/2023/02/increasing-our-ads-transparency/" }, choices, deletion]
  },
  keep_opt_out: {
    title: "Keep an advertising opt-out",
    risk: "You can leave cookies alone after opting out. Clearing them can remove a choice saved in this browser.",
    checklist: ["Check the specific opt-out first. If it is still on, stop.", "After clearing cookies, renew only the missing choice and save.", "Reopen settings in the same profile. Check the choice privately."],
    finish: {
      question: "Does the opt-out still show after you reopen settings in this profile?",
      yes: "Stop here. Keep the saved choice and browser protection in place.",
      no: "Set the opt-out again and reopen settings. If it still will not save, check for a supported account option. Avoid weakening protection across sites.",
      example: "The opt-out switches back when I reopen settings in the same profile."
    },
    first: "Reopen the site’s privacy or ad settings in the same browser profile. Look for the opt-out you chose. If it is still on, stop. Leave unrelated settings and cookies alone.",
    check: "If you already cleared data, set any missing opt-out again, then reopen the settings to confirm it stuck. Check other devices and account settings separately.",
    limit: "A saved setting does not prove the site honors it. A separate cookie preference or browser signal alone cannot confirm this opt-out. Blocking cookies can prevent some choices from being saved. Keep protections on. Opting out cannot recall information already shared.",
    sources: [choices, cookies, tracking]
  },
  site_reset: {
    title: "Reset a single site",
    risk: "A site may keep its theme in local storage or in your account. Even a one-site reset can sign you out and erase that site’s ad choices and local saves.",
    checklist: ["Try the site’s own setting. Protect saves and note privacy choices.", "If needed, reset only that site, then restore missing opt-outs.", "Reopen settings and verify both the change and your choices."],
    finish: {
      question: "Did the setting change and did your privacy choices survive?",
      yes: "Leave the rest of your browser data alone.",
      no: "Reapply any missing opt-out and check it again. For a returning theme, check the site account and system appearance before deleting anything else.",
      example: "One display setting returns after I sign in again."
    },
    first: "Try the site’s own setting first. If it works, stop. Otherwise save work, check backups and note which privacy choices to restore. Find the site in the browser’s site data settings. Check what is grouped with it. Remove only that site’s data, keep history and immediately restore missing choices.",
    check: "Reopen the site. Reapply lost privacy choices. If the setting returns after sign-in, check the account and system theme before deleting anything else.",
    limit: "History, site storage and records held by the service are separate. Check what the browser groups together before you confirm.",
    sources: [cookies, deletion]
  },
  cookie_choice: {
    title: "Keep a cookie refusal in place",
    risk: "Rejecting optional cookies can reduce tracking. It cannot stop every request. Deleting site data or closing a private session can discard the choice.",
    checklist: ["If asked again, reject optional cookies and save.", "Reopen the page and check its privacy settings in the same profile.", "If the choice is gone, save it again and check automatic clearing."],
    finish: {
      question: "Are optional cookies still off when you reopen privacy settings?",
      yes: "Leave the saved choice in place. An older cookie alone cannot show that collection continued.",
      no: "Reject optional uses again and save. Reopen in the same profile. Check for automatic clearing or a private session. Keep tracking protection on.",
      example: "The banner returned after I saved a refusal in the same browser."
    },
    first: "Reject optional uses and save. Leave browser protections on. If the banner returns, decline again. Avoid erasing the saved choice just to remove old analytics cookies.",
    check: "Close and reopen the page in the same browser profile. Reopen privacy settings and check the optional switches. If the choice is missing, save it again and check for automatic clearing.",
    limit: "A repeated prompt alone does not prove the site ignored you. A saved switch or an old cookie alone cannot establish what was sent.",
    sources: [cookies, privateMode, choices]
  },
  game_progress: {
    title: "Protect a child’s saved game",
    risk: "Do not clear site data yet. Progress may exist only in this browser. If you are playing in a private window, keep it open while you check for an export or backup. Closing it can erase the save.",
    checklist: ["Keep the original profile. For future saves, avoid private play.", "Check the game for a save export or an existing account backup.", "If you cannot verify recovery without risking the original, stop."],
    finish: {
      question: "Can you recover the current save without relying on data in this browser?",
      yes: "Only consider clearing this one site after you have verified recovery and can accept losing its settings and sign-in. Keep the backup.",
      no: "Keep the original profile. Do not clear site data. Check the game’s help for recovery options. A deleted local save may be unrecoverable.",
      example: "My game reopens, but I cannot find a way to back up the save."
    },
    first: "Do not clear site data yet. Keep the profile with the existing save. Check the game’s export or backup options. For a new game use a separate, persistent profile if available. Keep tracking protection on and deny unnecessary permissions.",
    check: "Check that the backup covers the current save. If supported, restore it in a separate profile only if you can do so without syncing or overwriting the original.",
    limit: "Reopening the game cannot prove a save will survive clearing data. A profile may be accessible to others on the device. Deleting a local save cannot recall data already sent.",
    sources: [profiles, privateMode, permissions, deletion]
  },
  private_reading: {
    title: "Read a sensitive page more privately",
    risk: "An article’s title or address can reveal the topic. Keep it and any screenshots private. A homepage test cannot show who received a particular article or identify a reader.",
    checklist: ["Use an unmanaged personal device off work networks and VPNs.", "Enable tracking protection before reading.", "Stay signed out and keep the address private."],
    finish: {
      question: "Are you on your own unmanaged device and connection, outside work monitoring?",
      yes: "Keep protection on. The website can still receive your request.",
      no: "Wait until you can use a personal device and connection without a work VPN. A private window alone cannot hide a managed device’s activity.",
      example: "I need to check whether my browser is managed."
    },
    first: "Before opening it, use a personal, unmanaged device on a personal connection outside any work VPN. Turn on tracking protection and avoid signing in.",
    check: "Check whether the browser is managed. Keep sensitive addresses and network logs private. For local history, use a private window and close all private windows afterward.",
    limit: "The site can still receive the page request. Private browsing cannot hide activity from device monitoring or guarantee that embedded services learn nothing.",
    sources: [privateMode, { title: "Chrome · Check who manages the browser", url: "https://support.google.com/chrome/answer/9281740?hl=en" },
      { title: "FTC and HHS · Health site tracking risks", url: "https://www.ftc.gov/news-events/news/press-releases/2023/07/ftc-hhs-warn-hospital-systems-telehealth-providers-about-privacy-security-risks-online-tracking" }]
  },
  search_text: {
    title: "Check where your typing goes",
    risk: "Text can leave a browser before you press Enter. A website’s search box and the browser’s address bar can send text to different places.",
    checklist: ["Identify which box you use before changing settings.", "For the address bar, check the browser’s search provider.", "For a website’s own search box, check its settings or help page."],
    finish: {
      question: "Do you know which service provides suggestions for this box?",
      yes: "Keep private terms out of online suggestions. Results and later visits are separate.",
      no: "Check whether this is the browser address bar or a website’s search field. If you are unsure where text goes, leave private details out.",
      example: "Suggestions appear in a website search box before I submit."
    },
    first: "For a site’s search box, check its own suggestion settings. For the address bar, check the default search engine. In desktop Chrome, turning off Improve search suggestions limits those suggestions. Basic spell check uses local spelling suggestions.",
    check: "Address bar settings do not control a site’s own suggestions. Keep private text out of the box. Only test a site you own or have permission to test, using invented text.",
    limit: "A search, a sponsored click and a later page load are separate events. Contact with another service on a result page does not establish that it received the query.",
    sources: [{ title: "Chrome · Address bar suggestions", url: "https://support.google.com/chrome/answer/13730681?hl=en&co=GENIE.Platform%3DDesktop" },
      { title: "Chrome · Basic and enhanced spell check", url: "https://support.google.com/chrome/answer/12027911?hl=en" }]
  },
  broken_page: {
    title: "Fix a video or lesson that will not load",
    risk: "An exception can stay on after you close the tab. Keep protection on everywhere else. A playback failure alone does not identify the cause.",
    checklist: ["Try the lesson with protection on. Check playback and saved progress.", "If needed, allow only this trusted site, test, then restore protection.", "Check that the exception is gone, even if the video still fails."],
    finish: {
      question: "Did the lesson play and is tracking protection back on?",
      yes: "Keep protection on. Check that your progress was saved.",
      no: "Restore protection even if playback failed. Reopen the site’s protection controls to verify. If playback requires an exception, ask for a supported player or another format.",
      example: "The video only plays with a site exception. I turned protection back on."
    },
    first: "Check the connection and browser version. Try playback and saving progress with protection on. On a managed device, ask the administrator before changing a setting.",
    check: "On your own device, if needed, make an exception only for the trusted site. Reload and test playback. Remove the exception as soon as you finish or if it fails. In Firefox, open the shield, turn protection back on and verify it is active.",
    limit: "An exception can allow trackers on that site. Remove it if it did not help. A blocker cannot replace child safety settings.",
    sources: [protection, tracking]
  },
  app_or_web: {
    title: "Use a website instead of an app",
    risk: "Switching to the website does not stop tracking. It can reduce app access. The service can still see requests, viewing and account activity.",
    checklist: ["Stay signed out where possible.", "Block unnecessary site permissions.", "Check the installed app’s access separately."],
    finish: {
      question: "Have you checked permissions for both the site and any installed app?",
      yes: "Keep only necessary access. Viewing and account activity can still be visible to the service.",
      no: "Review browser site settings and device app permissions separately. Remove access you do not need and check that essential features still work.",
      example: "A permission is off in the browser but still enabled in the app."
    },
    first: "Stay signed out where possible. Deny unnecessary site permissions such as location, camera and microphone. Keep tracker blocking enabled.",
    check: "Review the site’s permissions in the browser and the installed app’s permissions separately. Using the site does not revoke the app’s existing access.",
    limit: "Private browsing still lets the service observe activity during the session. Comparing actual collection requires comparable tests of both versions.",
    sources: [tracking, permissions, privateMode]
  },
  location: {
    title: "Get a forecast without precise location",
    risk: "A location permission can be broader than a forecast needs. Changing apps or permissions can also affect timely local warnings.",
    checklist: ["Keep a working warning channel.", "Try a city instead of precise location.", "Check the area covered before removing an app."],
    finish: {
      question: "Do you have a working source of the warnings you need for this area?",
      yes: "Keep that channel available when using a city forecast.",
      no: "Keep your current alerts until you confirm a replacement covers the area and the hazards you rely on. A bookmark alone cannot do that.",
      example: "I can see a forecast but need to check which alerts will still arrive."
    },
    first: "Try a nearby city or general area instead of granting precise or background location. Confirm the forecast covers the right area.",
    check: "Before removing an app, check which alerts you rely on and keep a working warning channel. In the US, check Wireless Emergency Alerts and local warning options.",
    limit: "A forecast bookmark cannot replace push warnings. Emergency alerts cover selected threats. The website can still see a network address and the area you enter.",
    sources: [permissions, { title: "NWS · Local forecasts", url: "https://www.weather.gov/" },
      { title: "NWS · Wireless Emergency Alerts", url: "https://www.weather.gov/wrn/wea" }]
  },
  share_logs: {
    title: "Get help without sharing a private log",
    risk: "Do not upload a screenshot or network log for a public diagnosis. A log can contain account details, page addresses, form data and cookies. Even a sanitized export may retain revealing content.",
    checklist: ["Keep logs and screenshots on your device, even after filtering.", "Describe the symptom with a made-up example.", "Leave out addresses, account details and values."],
    finish: {
      question: "Can you describe the problem without showing private details or a file?",
      yes: "Use that description alone. Keep the original recording on your device.",
      no: "Skip the upload. Reproduce the symptom with invented data if possible, or ask how to check it locally. Leave out cookie names and values.",
      example: "I saw a blocked request after I changed a setting. What can I check locally?"
    },
    first: "Keep raw logs, full URLs and screenshots on your device. Describe the symptom and the type of request in words. Use a made-up example if needed.",
    check: "Review your description locally. Leave out private domains, paths, search terms, personal identifiers, headers and values. If unsure, leave the detail out.",
    limit: "Removing a few sensitive headers cannot make a recording safe to post. A list of hosts alone cannot prove what was shared.",
    sources: [{ title: "Chrome DevTools · Sanitized network exports", url: "https://developer.chrome.com/docs/devtools/network/reference/" }]
  }
};

export type PrivacyGoal = keyof typeof steps;
export const privacyGoals = Object.keys(steps) as PrivacyGoal[];

export function privacyStep(goal: PrivacyGoal) {
  return { kind: "guidance" as const, goal, id: "guide-" + goal, privateCheck: privateHelp,
    ...steps[goal], reviewed: stepsReviewed,
    url: "https://sitebehavior.org" + stepsPath + "#" + goal };
}

// Put the decision and stopping point together. Recovery details below
// apply only when the local check fails, never as additional defaults.
const taskAdvice: Partial<Record<PrivacyGoal, string>> = {
  keep_opt_out: "In the same browser profile, open the site’s privacy settings and check your specific ad opt-out. " +
    "If it is active, stop. Renew only that choice if it is missing, save, then reopen the settings to verify. " +
    "Leave unrelated settings alone. A saved choice does not prove the site honors it.",
  shared_history: oneVisit + " " + verifyVisit
};

export function privacyGuide(goal: PrivacyGoal) {
  const guide = privacyStep(goal);
  const risk = goal === "cookie_choice" ?
    "Rejecting optional cookies may leave some requests in place. Deleting site data or closing a private session can discard the choice." :
    guide.risk;
  return {
    access: "Read-only guide. This service cannot read or change your browser history, cookies or settings.",
    answer: taskAdvice[goal] ?? [risk, ...guide.checklist, guide.limit].join(" "),
    ...guide, risk, title: "How to " + guide.title[0].toLowerCase() + guide.title.slice(1),
    // The general page also covers other devices. This task is limited to
    // the choice in the current profile unless the reader asks for more.
    ...(goal === "keep_opt_out" && {
      check: "If clearing cookies erased this choice, set any missing opt-out again, save and reopen the settings in this profile. Leave an active choice alone.",
      limit: "A saved setting does not prove the site honors it. Check only this choice in this profile. Leave other controls alone. Opting out cannot recall information already shared."
    })
  };
}

// Match tasks separately from the evidence. Never return the query
// or turn advice into evidence of how any particular website behaves.
// Keep the object and the operation distinct. For example, "video" or
// "screenshot" alone is not a playback or disclosure problem.
const topics: Record<PrivacyGoal, (topic: string) => boolean> = {
  shared_history: t =>
    /\b((?:browsing|browser|page|tab) history|history (?:entry|items?|titles?|sync|on (?:a )?shared)|page title|recently closed|closed tabs?)\b/.test(t) ||
    (/\bvisits?\b/.test(t) && /\b(delete|remove|hide)\b/.test(t)) ||
    (/\b(entries|entry|title)\b/.test(t) && /\bhistory\b/.test(t)),
  repeat_ads: t =>
    /\b(retargeting|remarketing|ad (?:privacy|preferences|explanation))\b/.test(t) ||
    (/\b(ads?|adverts?|advertiser)\b/.test(t) &&
      /\b(product|gift|shopping|order|targeted|personalized|repeat(?:ed)?|appearing|hide|block|seeing|limit|stop)\b/.test(t)),
  keep_opt_out: t => /\b(opt(?:ed)? ?outs?|(?:ad|advertising) choices?|adchoices|ad preferences off)\b/.test(t),
  site_reset: t =>
    /\b(dark mode|saved settings|(?:web)?site (?:data|remembers settings))\b/.test(t) ||
    (/\blocal storage\b/.test(t) && !/\b(capacity|disk space)\b/.test(t)) ||
    (/\btheme\b/.test(t) && /\b(browser|(?:web)?site|remembered|stuck)\b/.test(t)) ||
    (/\b(?:web)?site\b/.test(t) && /\b(reset|forget|clear data|delete data|remove data)\b/.test(t) &&
      !/\b(password|account|bookmarks?)\b/.test(t)),
  cookie_choice: t =>
    /\b(cookie (?:banners?|prompts?|pop ?ups?|choices?|consent|refusal|rejection|preferences?)|consent (?:banner|preference|prompt))\b/.test(t) ||
    (/\bcookies?\b/.test(t) && (/\b(reject(?:ing|ed)?|declin(?:e|ed|ing)|turn(?:ed|ing)? down|refus(?:e|ed|ing)|asking again|keeps asking)\b/.test(t) ||
      (/\banalytics\b/.test(t) && /\b(disabled|off|remain|after)\b/.test(t)))),
  game_progress: t =>
    /\b(saved? games?|game (?:saves?|data|progress)|browser games?|play(?:ing)? games?|saved progress|gameplay)\b/.test(t) ||
    (/\bgames?\b/.test(t) && /\b(levels?|(?:web)?site data|private (?:session|browsing|window)|incognito)\b/.test(t) &&
      !/\b(design|designing)\b/.test(t)),
  private_reading: t => /\b(private reading|(?:sensitive|medical|health) (?:pages?|articles?|topics?|sites?)|read(?:ing)? (?:an? )?article|work (?:device|computer|network)|employer monitoring)\b/.test(t),
  search_text: t => /\b(typed text|typing|before (?:enter|submission|submitting)|address bar|auto ?complete|search (?:box|suggestions)|spell ?check)\b/.test(t),
  broken_page: t =>
    /\b(blocker (?:breaks|broke)|ad blocker (?:for|on) (?:school|lessons?)|tracking protection exceptions?|turn (?:tracking )?protection back on|lesson (?:player|playback|videos?))\b/.test(t) ||
    (/\b(videos?|lessons?|player|playback|streaming)\b/.test(t) &&
      /\b(broken|blocked|blocking|school|homework|video playback|tracking protection|restore protection|exception|stopped working|(?:won t|will not|can t) (?:play|load)|not (?:playing|loading))\b/.test(t)),
  app_or_web: t => /\b(app (?:vs|versus|or|instead of) (?:the )?(?:web|website|browser)|(?:browser|web|website) (?:vs|versus|or|instead of) (?:an? |the )?app|app (?:permissions|tracking))\b/.test(t),
  location: t => /\b(precise location|background location|location permissions?|weather (?:apps?|alerts?|forecast)|forecast location)\b/.test(t),
  share_logs: t =>
    /\bnetwork (?:logs?|capture)\b/.test(t) ||
    (/\b(har|screenshots?|browser capture|brows(?:er|ing) history)\b/.test(t) &&
      /\b(shar(?:e|ing)|send|post|upload|redact|safe|sanitized|export)\b/.test(t)) ||
    /\b(har file|(?:ad|network|cookies?|settings) screenshots?)\b/.test(t)
};

export function matchingGoals(terms: string, siteScoped: boolean) {
  const phrase = terms.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const found = new Set(privacyGoals.filter(goal => topics[goal](phrase)));
  if (found.has("keep_opt_out")) {
    const analytics = /\banalytics\b/.test(phrase);
    if (analytics) found.add("cookie_choice");
    if ((analytics || /\b(newsletters?|emails?|mailing list|surveys?)\b/.test(phrase)) &&
        !/\b(ads?|advertising|adchoices)\b/.test(phrase)) found.delete("keep_opt_out");
  }
  // A broad cleanup question is not a request to reset a particular site.
  // Preserve both kinds of choice unless a more specific task was given.
  if (!found.size && /\b((?:clear(?:ing)?|delet(?:e|ing)|remov(?:e|ing)) (?:my |all )?(?:cookies|brows(?:er|ing) data)|cookie deletion)\b/.test(phrase)) {
    found.add("keep_opt_out");
    found.add("cookie_choice");
  }
  if (!found.size && siteScoped && /\b(?:keystrokes?|form submission|pre submission|search text|press(?:ing)? enter)\b/.test(phrase)) found.add("search_text");
  if (!found.size && siteScoped && /\barticles?\b/.test(phrase)) found.add("private_reading");
  // Prioritize risks that would be hard to undo when two tasks overlap.
  const first: PrivacyGoal[] = ["share_logs", "keep_opt_out", "game_progress", "cookie_choice", "shared_history", "site_reset"];
  return [...new Set([...first, ...found])].filter(goal => found.has(goal)).slice(0, 2);
}

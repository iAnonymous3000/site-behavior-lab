/**
 * Expanded global multi-region entity catalog & corporate ownership graph for
 * Site Behavior Lab v3.
 *
 * Covers entities across US, EU/UK, APAC (CN/JP/KR/IN/SEA), RU, LATAM,
 * and global infrastructure with explicit parent-organization rollups
 * and functional categories.
 */

import { CATALOG_F4D55DB5, CATALOG_F4D55DB5_DIGEST } from "./catalog-f4d55db5";
import { PUBLISHED_CATALOG_DIGEST_V3, PUBLISHED_CATALOG_V3 } from "./published-catalog";
import { sha256Hex } from "../sha256";
import {
  isTrackingServiceCategoryV3,
  type EntityAttributionV3,
  type EntityRegionV3,
  type ServiceCategoryV3
} from "./schema";

export type EntityCatalogEntryV3 = {
  entity: string;
  parentOrg: string;
  category: ServiceCategoryV3;
  region: EntityRegionV3;
  suffixes: readonly string[];
  aliases?: readonly string[];
};

// Keep the offline reader compact alongside both frozen catalogs. Expand
// the same six columns to named fields once, before indexing and hashing.
type CatalogRow = readonly [
  entity: string, parentOrg: string, category: ServiceCategoryV3, region: EntityRegionV3,
  suffixes: readonly string[], aliases: readonly string[]
];
const rows: readonly CatalogRow[] = [
  // --- Alphabet / Google ---
  ["Google Analytics", "Alphabet", "analytics", "US", ["google-analytics.com", "analytics.google.com", "ssl.google-analytics.com"], ["google", "google analytics", "ga4"]],
  ["Google services", "Alphabet", "other", "US", ["google.com"], ["google"]],
  ["Google ad traffic quality", "Alphabet", "other", "US", ["adtrafficquality.google"], ["google"]],
  ["Google Tag Manager", "Alphabet", "tag-manager", "US", ["googletagmanager.com"], ["google", "google tag manager", "gtm"]],
  ["Google Ads / DoubleClick", "Alphabet", "advertising", "US", ["doubleclick.net", "googleadservices.com", "googlesyndication.com", "adservice.google.com", "2mdn.net", "googletraveladservices.com", "imasdk.googleapis.com"], ["google", "doubleclick", "google ads", "adsense", "admob"]],
  ["Google Funding Choices", "Alphabet", "consent-platform", "US", ["fundingchoicesmessages.google.com"], ["funding choices"]],
  ["YouTube", "Alphabet", "social-widget", "US", ["youtube.com", "youtube-nocookie.com", "ytimg.com", "googlevideo.com"], ["youtube", "google"]],
  ["Google Fonts / Static", "Alphabet", "cdn-infra", "US", ["fonts.googleapis.com", "fonts.gstatic.com", "ajax.googleapis.com", "gstatic.com"], ["google"]],
  ["Google reCAPTCHA", "Alphabet", "anti-bot", "US", ["recaptcha.net"], ["recaptcha", "google"]],
  ["Firebase", "Alphabet", "analytics", "US", ["firebaseio.com", "firebaselogging-pa.googleapis.com", "firebaseinstallations.googleapis.com"], ["firebase", "google"]],

  // --- Meta ---
  ["Meta Pixel / Facebook", "Meta", "advertising", "US", ["connect.facebook.net", "atdmt.com"], ["meta", "facebook", "meta pixel", "facebook pixel", "facebook ads", "meta ads"]],
  ["Meta static assets", "Meta", "cdn-infra", "US", ["fbcdn.net", "fbsbx.com"], ["meta"]],
  ["Facebook services", "Meta", "other", "US", ["facebook.com", "facebook.net"], ["facebook", "meta"]],
  ["Instagram", "Meta", "social-widget", "US", ["instagram.com"], ["instagram", "meta"]],
  ["Instagram media", "Meta", "cdn-infra", "US", ["cdninstagram.com"], ["instagram", "meta"]],
  ["WhatsApp", "Meta", "social-widget", "US", ["whatsapp.com", "whatsapp.net"], ["whatsapp", "meta"]],

  // --- Microsoft ---
  ["Microsoft Advertising", "Microsoft", "advertising", "US", ["bat.bing.com", "adnxs.com", "adnxs-simple.com", "appnexus.com", "xandr.com"], ["microsoft", "bing", "xandr", "appnexus", "bing ads", "microsoft ads"]],
  ["Bing services", "Microsoft", "other", "US", ["bing.com"], ["bing", "microsoft"]],
  ["Microsoft Clarity", "Microsoft", "session-replay", "US", ["clarity.ms"], ["clarity", "microsoft clarity", "microsoft"]],
  ["LinkedIn", "Microsoft", "advertising", "US", ["ads.linkedin.com", "px.ads.linkedin.com", "snap.licdn.com", "bizographics.com"], ["linkedin", "microsoft"]],
  ["LinkedIn services", "Microsoft", "other", "US", ["linkedin.com"], ["linkedin", "microsoft"]],
  ["LinkedIn assets", "Microsoft", "cdn-infra", "US", ["licdn.com"], ["linkedin", "microsoft"]],
  ["Microsoft Azure CDN", "Microsoft", "cdn-infra", "US", ["azureedge.net", "azurefd.net", "msecnd.net"], ["azure", "microsoft"]],
  ["Application Insights", "Microsoft", "error-monitoring", "US", ["monitor.azure.com", "dc.services.visualstudio.com"], ["microsoft"]],

  // --- Amazon ---
  ["Amazon Ads", "Amazon", "advertising", "US", ["amazon-adsystem.com", "assoc-amazon.com", "serving-sys.com", "sizmek.com"], ["amazon", "amazon ads", "sizmek", "amazon advertising"]],
  ["Amazon CloudFront", "Amazon", "cdn-infra", "US", ["cloudfront.net"], ["amazon", "aws", "cloudfront"]],
  ["Twitch", "Amazon", "social-widget", "US", ["twitch.tv", "ttvnw.net", "jtvnw.net"], ["twitch", "amazon"]],

  // --- ByteDance / TikTok ---
  ["TikTok", "ByteDance", "advertising", "APAC", ["analytics.tiktok.com", "business-api.tiktok.com"], ["tiktok", "bytedance"]],
  ["TikTok services", "ByteDance", "other", "APAC", ["tiktok.com", "byteoversea.com", "musical.ly"], ["tiktok", "bytedance"]],
  ["ByteDance assets", "ByteDance", "cdn-infra", "APAC", ["tiktokcdn.com", "ibytedtos.com"], ["bytedance"]],

  // --- X Corp ---
  ["X (Twitter)", "X Corp", "advertising", "US", ["ads-twitter.com", "analytics.twitter.com"], ["twitter", "x corp", "twitter ads", "twitter pixel", "x (formerly twitter)", "x ads"]],
  ["X services", "X Corp", "other", "US", ["x.com", "twitter.com", "t.co"], ["twitter", "x corp"]],
  ["X media", "X Corp", "cdn-infra", "US", ["twimg.com"], ["twitter", "x corp"]],

  // --- Snap / Pinterest / Reddit / Quora / Nextdoor ---
  ["Snap", "Snap Inc.", "advertising", "US", ["sc-static.net", "tr.snapchat.com"], ["snapchat", "snap", "snapchat ads", "snapchat pixel"]],
  ["Snap services", "Snap Inc.", "other", "US", ["snapchat.com", "snapkit.com"], ["snapchat", "snap"]],
  ["Pinterest", "Pinterest", "advertising", "US", ["ct.pinterest.com"], ["pinterest"]],
  ["Pinterest services", "Pinterest", "other", "US", ["pinterest.com"], ["pinterest"]],
  ["Pinterest media", "Pinterest", "cdn-infra", "US", ["pinimg.com"], ["pinterest"]],
  ["Reddit", "Reddit", "advertising", "US", ["alb.reddit.com", "events.redditmedia.com"], ["reddit"]],
  ["Reddit services", "Reddit", "other", "US", ["reddit.com"], ["reddit"]],
  ["Reddit assets", "Reddit", "cdn-infra", "US", ["redditstatic.com"], ["reddit"]],
  ["Quora", "Quora", "advertising", "US", ["q.quora.com"], ["quora"]],
  ["Quora services", "Quora", "other", "US", ["quora.com"], ["quora"]],
  ["Nextdoor", "Nextdoor", "advertising", "US", ["flask.nextdoor.com"], ["nextdoor"]],
  ["Nextdoor services", "Nextdoor", "other", "US", ["nextdoor.com"], ["nextdoor"]],

  // --- Adobe ---
  ["Adobe Experience Cloud", "Adobe", "analytics", "US", ["omtrdc.net", "2o7.net", "adobedtm.com", "adobedc.net", "demdex.net", "everesttech.net", "tt.omtrdc.net"], ["adobe", "omniture", "adobe analytics", "audience manager"]],
  ["Marketo", "Adobe", "marketing-automation", "US", ["marketo.com", "marketo.net", "mktoresp.com", "munchkin.marketo.net"], ["marketo", "adobe"]],

  // --- Oracle ---
  ["Oracle Advertising / BlueKai", "Oracle", "advertising", "US", ["bluekai.com", "bkrtx.com", "addthis.com", "addthisedge.com", "moatads.com", "moatpixel.com", "grapeshot.co.uk"], ["oracle", "bluekai", "moat", "addthis"]],
  ["Oracle Eloqua", "Oracle", "marketing-automation", "US", ["eloqua.com", "en25.com"], ["eloqua", "oracle"]],

  // --- Salesforce ---
  ["Salesforce Marketing / Krux", "Salesforce", "marketing-automation", "US", ["krxd.net", "pardot.com", "evergage.com", "exacttarget.com"], ["salesforce", "pardot", "krux", "evergage"]],
  ["Salesforce services", "Salesforce", "other", "US", ["salesforce.com", "salesforceliveagent.com"], ["salesforce"]],

  // --- AdTech Exchanges / DSPs / SSPs / Verification ---
  ["The Trade Desk", "The Trade Desk", "advertising", "US", ["adsrvr.org", "thetradedesk.com", "uidapi.com"], ["the trade desk", "tradedesk", "uid2"]],
  ["Criteo", "Criteo", "advertising", "EU", ["criteo.com", "criteo.net", "gum.criteo.com"], ["criteo"]],
  ["Taboola", "Taboola", "advertising", "US", ["taboola.com", "taboolasyndication.com", "trc.taboola.com"], ["taboola"]],
  ["Outbrain", "Teads", "advertising", "US", ["outbrain.com", "outbrainimg.com", "zemanta.com"], ["outbrain", "zemanta"]],
  ["Teads", "Teads", "advertising", "EU", ["teads.tv", "a.teads.tv"], ["teads"]],
  ["Magnite", "Magnite", "advertising", "US", ["rubiconproject.com", "magnite.com", "spotxchange.com", "spotx.tv"], ["magnite", "rubicon", "spotx"]],
  ["PubMatic", "PubMatic", "advertising", "US", ["pubmatic.com", "ads.pubmatic.com"], ["pubmatic"]],
  ["OpenX", "OpenX", "advertising", "US", ["openx.net", "openx.com"], ["openx"]],
  ["Index Exchange", "Index Exchange", "advertising", "US", ["casalemedia.com", "indexexchange.com", "indexww.com"], ["index exchange", "casale media"]],
  ["TripleLift", "TripleLift", "advertising", "US", ["3lift.com"], ["triplelift"]],
  ["Equativ (Smart AdServer)", "Equativ", "advertising", "EU", ["smartadserver.com", "sascdn.com", "equativ.com", "sharethrough.com"], ["equativ", "smart adserver", "sharethrough"]],
  ["Yahoo Advertising", "Yahoo", "advertising", "US", ["advertising.com", "adtech.de", "adtechus.com", "gemini.yahoo.com", "analytics.yahoo.com", "sp.analytics.yahoo.com", "oath.com"], ["yahoo", "oath", "verizon media"]],
  ["Media.net", "Media.net", "advertising", "APAC", ["media.net", "contextual.media.net"], ["media.net"]],
  ["StackAdapt", "StackAdapt", "advertising", "US", ["stackadapt.com", "srv.stackadapt.com"], ["stackadapt"]],
  ["AdRoll / NextRoll", "NextRoll", "advertising", "US", ["adroll.com", "nextroll.com"], ["adroll", "nextroll"]],
  ["Sovrn", "Sovrn", "advertising", "US", ["lijit.com", "sovrn.com"], ["sovrn", "lijit"]],
  ["Quantcast", "Quantcast", "advertising", "US", ["quantserve.com", "quantcount.com", "quantcast.com"], ["quantcast"]],
  ["Comscore", "Comscore", "analytics", "US", ["scorecardresearch.com", "comscore.com"], ["comscore", "scorecardresearch"]],
  ["Nielsen", "Nielsen", "analytics", "US", ["imrworldwide.com", "nielsen.com", "exelator.com"], ["nielsen", "exelate"]],
  ["DoubleVerify", "DoubleVerify", "advertising", "US", ["doubleverify.com", "dvtp.io"], ["doubleverify"]],
  ["Integral Ad Science (IAS)", "Integral Ad Science", "advertising", "US", ["adsafeprotected.com", "iasds01.com"], ["integral ad science", "ias"]],
  ["MediaMath", "Infillion", "advertising", "US", ["mathtag.com"], ["mediamath"]],
  ["BidSwitch", "Criteo", "advertising", "EU", ["bidswitch.net"], ["bidswitch"]],
  ["GumGum", "GumGum", "advertising", "US", ["gumgum.com"], ["gumgum"]],
  ["Kargo", "Kargo", "advertising", "US", ["krg.com", "kargo.com"], ["kargo"]],
  ["Yieldmo", "Yieldmo", "advertising", "US", ["yieldmo.com"], ["yieldmo"]],
  ["Mediavine", "Mediavine", "advertising", "US", ["mediavine.com"], ["mediavine"]],
  ["Raptive (AdThrive)", "Raptive", "advertising", "US", ["adthrive.com", "cafemedia.com"], ["raptive", "adthrive", "cafemedia"]],
  ["Prebid", "Prebid", "other", "GLOBAL", ["prebid.org", "pbjs.org"], ["prebid"]],
  ["RTB House", "RTB House", "advertising", "EU", ["creativecdn.com", "rtbhouse.com"], ["rtb house"]],
  ["Adform", "Adform", "advertising", "EU", ["adform.net", "adform.com"], ["adform"]],
  ["Improve Digital", "Azerion", "advertising", "EU", ["360yield.com", "improvedigital.com"], ["improve digital", "azerion"]],
  ["Seedtag", "Seedtag", "advertising", "EU", ["seedtag.com"], ["seedtag"]],
  ["Ogury", "Ogury", "advertising", "EU", ["ogury.com", "presage.io"], ["ogury"]],
  ["AppLovin / Adjust", "AppLovin", "advertising", "US", ["applovin.com", "adjust.com"], ["applovin", "adjust", "adjust sdk"]],
  ["Unity Ads / ironSource", "Unity", "advertising", "US", ["unityads.unity3d.com", "supersonicads.com"], ["unity", "ironsource"]],

  // --- Identity Brokers & Data Management ---
  ["LiveRamp", "LiveRamp", "identity-broker", "US", ["rlcdn.com", "liveramp.com", "pippio.com", "idsync.rlcdn.com"], ["liveramp"]],
  ["ID5", "ID5", "identity-broker", "UK", ["id5-sync.com", "id5.io"], ["id5"]],
  ["Lotame", "Publicis Groupe", "identity-broker", "US", ["crwdcntrl.net", "lotame.com"], ["lotame"]],
  ["Epsilon / Conversant", "Publicis Groupe", "identity-broker", "US", ["dotomi.com", "conversantmedia.com", "epsilon.com"], ["epsilon", "conversant", "publicis"]],
  ["Tapad", "Experian", "identity-broker", "US", ["tapad.com"], ["tapad", "experian"]],
  ["Neustar / TransUnion", "TransUnion", "identity-broker", "US", ["agkn.com", "neustar.biz"], ["neustar", "transunion"]],
  ["LiveIntent", "Zeta Global", "identity-broker", "US", ["liadm.com", "liveintent.com"], ["liveintent"]],
  ["Zeotap", "Zeotap", "identity-broker", "EU", ["zeotap.com"], ["zeotap"]],
  ["Permutive", "Permutive", "identity-broker", "UK", ["permutive.com", "permutive.app"], ["permutive"]],
  ["6sense", "6sense", "identity-broker", "US", ["6sc.co", "6sense.com"], ["6sense"]],
  ["Demandbase", "Demandbase", "identity-broker", "US", ["demandbase.com", "company-target.com"], ["demandbase"]],
  ["Clearbit", "HubSpot", "identity-broker", "US", ["clearbit.com", "clearbitjs.com"], ["clearbit", "hubspot"]],
  ["ZoomInfo", "ZoomInfo", "identity-broker", "US", ["ws.zoominfo.com", "zoominfo.com"], ["zoominfo"]],

  // --- Session Replay & Behavior Analytics ---
  ["Hotjar", "Contentsquare", "session-replay", "EU", ["hotjar.com", "hotjar.io"], ["hotjar", "contentsquare"]],
  ["Contentsquare", "Contentsquare", "session-replay", "EU", ["contentsquare.net", "contentsquare.com", "clicktale.net"], ["contentsquare", "clicktale"]],
  ["Heap", "Contentsquare", "analytics", "US", ["heapanalytics.com", "heap.io"], ["heap", "contentsquare"]],
  ["FullStory", "FullStory", "session-replay", "US", ["fullstory.com", "fullstorydev.com", "edge.fullstory.com"], ["fullstory"]],
  ["LogRocket", "LogRocket", "session-replay", "US", ["logrocket.com", "lr-ingest.com", "lr-in.com", "lr-in-prod.com"], ["logrocket"]],
  ["Quantum Metric", "Quantum Metric", "session-replay", "US", ["quantummetric.com"], ["quantum metric"]],
  ["Glassbox", "Glassbox", "session-replay", "US", ["glassboxdigital.io", "glassboxcdn.com"], ["glassbox"]],
  ["Mouseflow", "Mouseflow", "session-replay", "EU", ["mouseflow.com"], ["mouseflow"]],
  ["Lucky Orange", "Lucky Orange", "session-replay", "US", ["luckyorange.com", "luckyorange.net"], ["lucky orange"]],
  ["Crazy Egg", "Crazy Egg", "session-replay", "US", ["crazyegg.com"], ["crazy egg"]],
  ["Smartlook", "Cisco", "session-replay", "EU", ["smartlook.com", "smartlook.cloud"], ["smartlook"]],
  ["Inspectlet", "Inspectlet", "session-replay", "US", ["inspectlet.com"], ["inspectlet"]],
  ["SessionCam", "Glassbox", "session-replay", "UK", ["sessioncam.com"], ["sessioncam"]],
  ["Decibel", "Medallia", "session-replay", "UK", ["decibelinsight.net"], ["decibel", "medallia"]],

  // --- CDPs, Tag Managers & Product Analytics ---
  ["Twilio Segment", "Twilio", "cdp", "US", ["segment.io", "segment.com", "cdn.segment.com", "api.segment.io"], ["segment", "twilio", "segment.io", "segment.com"]],
  ["Tealium", "Tealium", "tag-manager", "US", ["tealiumiq.com", "tiqcdn.com", "tealium.com"], ["tealium"]],
  ["mParticle", "Rokt", "cdp", "US", ["mparticle.com"], ["mparticle"]],
  ["RudderStack", "RudderStack", "cdp", "US", ["rudderlabs.com", "rudderstack.com"], ["rudderstack"]],
  ["Amplitude", "Amplitude", "analytics", "US", ["amplitude.com", "amplitudeexperiment.com"], ["amplitude"]],
  ["Mixpanel", "Mixpanel", "analytics", "US", ["mixpanel.com", "mxpnl.com"], ["mixpanel"]],
  ["PostHog", "PostHog", "analytics", "US", ["posthog.com", "us.i.posthog.com", "eu.i.posthog.com"], ["posthog"]],
  ["Snowplow", "Snowplow", "analytics", "UK", ["snowplowanalytics.com", "snplow.net"], ["snowplow"]],
  ["Pendo", "Pendo", "analytics", "US", ["pendo.io"], ["pendo"]],
  ["Statsig", "Amplitude", "analytics", "US", ["statsig.com", "statsigapi.net"], ["statsig"]],
  ["Optimizely", "Optimizely", "analytics", "US", ["optimizely.com", "optimizelyedge.com"], ["optimizely"]],
  ["VWO", "Wingify", "analytics", "APAC", ["visualwebsiteoptimizer.com", "vwo.com"], ["vwo", "wingify"]],
  ["AB Tasty", "AB Tasty", "analytics", "EU", ["abtasty.com"], ["ab tasty"]],
  ["LaunchDarkly", "LaunchDarkly", "analytics", "US", ["launchdarkly.com"], ["launchdarkly"]],
  ["Chartbeat", "Chartbeat", "analytics", "US", ["chartbeat.com", "chartbeat.net"], ["chartbeat"]],
  ["Parse.ly", "Automattic", "analytics", "US", ["parsely.com"], ["parse.ly", "automattic"]],
  ["Matomo", "InnoCraft", "analytics", "EU", ["matomo.cloud", "matomo.org"], ["matomo", "piwik"]],
  ["Piwik PRO", "Piwik PRO", "analytics", "EU", ["piwik.pro", "containers.piwik.pro"], ["piwik pro"]],
  ["Plausible", "Plausible Insights", "analytics", "EU", ["plausible.io"], ["plausible", "plausible analytics", "plausible.io"]],
  ["Fathom Analytics", "Conva Ventures", "analytics", "US", ["usefathom.com"], ["fathom"]],
  ["Cloudflare Web Analytics", "Cloudflare", "analytics", "US", ["cloudflareinsights.com"], ["cloudflare"]],

  // --- EU / Regional Analytics, CNAME-Cloaking & Tag Managers ---
  ["Eulerian", "Eulerian Technologies", "analytics", "EU", ["eulerian.net", "eulerian.com"], ["eulerian"]],
  ["Piano / AT Internet", "Piano Software", "analytics", "EU", ["atinternet.com", "xiti.com", "pa-cd.com", "piano.io", "tinypass.com"], ["piano", "at internet", "xiti"]],
  ["Commanders Act", "Commanders Act", "tag-manager", "EU", ["tagcommander.com", "commander1.com", "commandersact.com"], ["commanders act", "tagcommander"]],
  ["Econda", "Econda", "analytics", "EU", ["econda-monitor.de", "econda.de"], ["econda"]],
  ["etracker", "etracker", "analytics", "EU", ["etracker.com", "etracker.de"], ["etracker"]],
  ["Mapp Intelligence (Webtrekk)", "Mapp Digital", "analytics", "EU", ["webtrekk.net", "wt-eu02.net", "mapp.com"], ["mapp", "webtrekk"]],
  ["INFOnline (IOAM)", "INFOnline", "analytics", "EU", ["ioam.de", "ivwbox.de"], ["infonline", "ioam", "ivw"]],
  ["Gemius", "Gemius", "analytics", "EU", ["hit.gemius.pl", "gemius.pl"], ["gemius"]],
  ["Kantar", "Kantar", "analytics", "UK", ["kantar.com", "research-int.se"], ["kantar"]],
  ["Mediascope", "Mediascope", "analytics", "RU", ["tns-counter.ru"], ["mediascope"]],
  ["Stape (sGTM Host)", "Stape", "server-side-tagging", "US", ["stape.io", "stape.net", "stape.eu"], ["stape"]],
  ["Addingwell (sGTM Host)", "Addingwell", "server-side-tagging", "EU", ["addingwell.io"], ["addingwell"]],

  // --- APAC / CN / JP / KR / RU / LATAM Trackers & Platforms ---
  ["Yandex Metrica / Ads", "Yandex", "analytics", "RU", ["mc.yandex.ru", "mc.yandex.com", "an.yandex.ru"], ["yandex", "yandex metrica"]],
  ["Yandex static assets", "Yandex", "cdn-infra", "RU", ["yastatic.net"], ["yandex"]],
  ["Yandex services", "Yandex", "other", "RU", ["yandex.ru"], ["yandex"]],
  ["VK / Top.Mail.Ru", "VK", "advertising", "RU", ["top-fwz1.mail.ru", "target.my.com"], ["vk", "mail.ru"]],
  ["VK services", "VK", "other", "RU", ["vk.com", "my.com"], ["vk"]],
  ["Baidu Tongji / Ads", "Baidu", "analytics", "CN", ["hm.baidu.com", "pos.baidu.com", "cpro.baidu.com"], ["baidu"]],
  ["Baidu services", "Baidu", "other", "CN", ["baidu.com"], ["baidu"]],
  ["Tencent Analytics / Ads", "Tencent", "advertising", "CN", ["gdt.qq.com", "e.qq.com", "tajs.qq.com"], ["tencent", "qq"]],
  ["Tencent assets", "Tencent", "cdn-infra", "CN", ["gtimg.cn"], ["tencent"]],
  ["Alibaba / Umeng / Alimama", "Alibaba Group", "advertising", "CN", ["mmstat.com", "cnzz.com", "umeng.com", "tanx.com"], ["alibaba", "umeng", "cnzz", "alimama"]],
  ["Alibaba assets", "Alibaba Group", "cdn-infra", "CN", ["alicdn.com"], ["alibaba"]],
  ["Yahoo Japan / LINE (LY Corp)", "LY Corporation", "advertising", "APAC", ["yjtag.jp", "tr.line.me"], ["yahoo japan", "line", "ly corporation"]],
  ["Yahoo Japan and LINE assets", "LY Corporation", "cdn-infra", "APAC", ["yimg.jp", "s.yimg.jp", "scdn.line-apps.com"], ["yahoo japan", "line"]],
  ["Rakuten Advertising", "Rakuten", "advertising", "APAC", ["linksynergy.com", "rmtag.com"], ["rakuten", "linkshare"]],
  ["Rakuten services", "Rakuten", "other", "APAC", ["rakuten.com", "rakuten.co.jp"], ["rakuten"]],
  ["Naver Analytics / Ads", "Naver", "analytics", "APAC", ["wcs.naver.net", "siape.veta.naver.com"], ["naver"]],
  ["Naver services", "Naver", "other", "APAC", ["naver.net"], ["naver"]],
  ["Kakao Pixel", "Kakao", "advertising", "APAC", ["track.tiara.kakao.com"], ["kakao", "daum"]],
  ["Kakao services", "Kakao", "other", "APAC", ["kakao.com"], ["kakao"]],
  ["Kakao assets", "Kakao", "cdn-infra", "APAC", ["t1.daumcdn.net"], ["kakao"]],
  ["MicroAd", "MicroAd", "advertising", "APAC", ["microad.jp"], ["microad"]],
  ["fluct", "fluct", "advertising", "APAC", ["fluct.jp"], ["fluct"]],
  ["Mercado Libre assets", "MercadoLibre", "cdn-infra", "LATAM", ["mlstatic.com"], ["mercadolibre"]],
  ["Mercado Libre services", "MercadoLibre", "other", "LATAM", ["mercadolibre.com"], ["mercadolibre"]],
  ["Navegg", "Dentsu", "identity-broker", "LATAM", ["navdmp.com", "navegg.com"], ["navegg"]],

  // --- Consent Management Platforms (CMPs) ---
  ["OneTrust", "OneTrust", "consent-platform", "US", ["cookielaw.org", "onetrust.com", "optanon.blob.core.windows.net"], ["onetrust", "optanon"]],
  ["Cookiebot (Usercentrics)", "Usercentrics", "consent-platform", "EU", ["cookiebot.com", "cookiebot.eu"], ["cookiebot", "usercentrics"]],
  ["Usercentrics", "Usercentrics", "consent-platform", "EU", ["usercentrics.eu", "usercentrics.com"], ["usercentrics"]],
  ["Didomi", "Didomi", "consent-platform", "EU", ["didomi.io", "privacy-center.org"], ["didomi"]],
  ["Sourcepoint", "Didomi", "consent-platform", "US", ["sp-prod.net", "sourcepoint.com", "privacy-mgmt.com"], ["sourcepoint"]],
  ["TrustArc", "TrustArc", "consent-platform", "US", ["trustarc.com", "truste.com"], ["trustarc", "truste"]],
  ["Quantcast Choice", "InMobi", "consent-platform", "US", ["quantcast.mgr.consensu.org", "cmp.inmobi.com"], ["quantcast choice", "inmobi"]],
  ["CookieYes", "CookieYes", "consent-platform", "UK", ["cookieyes.com"], ["cookieyes"]],
  ["Osano", "Osano", "consent-platform", "US", ["osano.com"], ["osano"]],
  ["Iubenda", "TeamSystem", "consent-platform", "EU", ["iubenda.com"], ["iubenda"]],
  ["Ketch", "Ketch", "consent-platform", "US", ["ketchcdn.com", "ketch.com"], ["ketch"]],
  ["Transcend", "Transcend", "consent-platform", "US", ["transcend-cdn.com", "transcend.io"], ["transcend"]],
  ["Termly", "Termly", "consent-platform", "US", ["termly.io"], ["termly"]],
  ["ConsentManager", "consentmanager AB", "consent-platform", "EU", ["consentmanager.net", "consentmanager.mgr.consensu.org"], ["consentmanager"]],

  // --- Marketing Automation / CRM / Messaging ---
  ["HubSpot", "HubSpot", "marketing-automation", "US", ["hubspot.com", "hs-scripts.com", "hs-analytics.net", "hsforms.net", "hs-banner.com", "hscollectedforms.net"], ["hubspot"]],
  ["Klaviyo", "Klaviyo", "marketing-automation", "US", ["klaviyo.com", "a.klaviyo.com"], ["klaviyo"]],
  ["Braze", "Braze", "marketing-automation", "US", ["braze.com", "braze.eu", "appboy.com"], ["braze", "appboy"]],
  ["Mailchimp", "Intuit", "marketing-automation", "US", ["mailchimp.com", "list-manage.com", "chimpstatic.com"], ["mailchimp", "intuit"]],
  ["Intercom", "Intercom", "marketing-automation", "US", ["intercom.io", "intercomcdn.com"], ["intercom"]],
  ["Drift", "Salesloft", "marketing-automation", "US", ["drift.com", "driftcdn.com", "driftt.com"], ["drift", "salesloft"]],
  ["Zendesk", "Zendesk", "marketing-automation", "US", ["zendesk.com", "zdassets.com", "zopim.com"], ["zendesk"]],
  ["ActiveCampaign", "ActiveCampaign", "marketing-automation", "US", ["trackcmp.net", "activehosted.com"], ["activecampaign"]],
  ["Iterable", "Iterable", "marketing-automation", "US", ["iterable.com"], ["iterable"]],
  ["OneSignal", "OneSignal", "marketing-automation", "US", ["onesignal.com"], ["onesignal"]],
  ["Attentive", "Attentive", "marketing-automation", "US", ["attn.tv", "attentivemobile.com"], ["attentive"]],
  ["Yotpo", "Yotpo", "marketing-automation", "US", ["yotpo.com"], ["yotpo"]],
  ["Shopify Analytics", "Shopify", "analytics", "US", ["monorail-edge.shopifysvc.com"], ["shopify"]],
  ["Shopify CDN", "Shopify", "cdn-infra", "GLOBAL", ["cdn.shopify.com"], ["shopify"]],
  ["Shopify services", "Shopify", "other", "GLOBAL", ["shopifycloud.com"], ["shopify"]],
  ["Impact assets", "impact.com", "cdn-infra", "US", ["impactcdn.com"], ["impact.com"]],
  ["CJ Affiliate / Epsilon", "Publicis Groupe", "advertising", "US", ["emjcd.com", "anrdoezrs.net"], ["cj affiliate", "commission junction", "epsilon"]],
  ["Awin affiliate network", "Awin", "advertising", "EU", ["awin1.com", "dwin1.com"], ["awin"]],
  ["ShareASale", "Awin", "advertising", "US", ["shareasale.com"], ["shareasale"]],

  // --- Error Monitoring / APM / RUM ---
  ["Sentry", "Functional Software", "error-monitoring", "US", ["sentry.io", "sentry-cdn.com"], ["sentry"]],
  ["Datadog RUM", "Datadog", "error-monitoring", "US", ["datadoghq.com", "datadoghq-browser-agent.com", "datadoghq.eu"], ["datadog"]],
  ["New Relic", "New Relic", "error-monitoring", "US", ["newrelic.com", "nr-data.net", "bam.nr-data.net"], ["new relic"]],
  ["Bugsnag", "SmartBear", "error-monitoring", "US", ["bugsnag.com"], ["bugsnag"]],
  ["Dynatrace", "Dynatrace", "error-monitoring", "US", ["dynatrace.com", "ruxit.com"], ["dynatrace"]],
  ["SpeedCurve", "Palo Alto Networks", "error-monitoring", "US", ["lux.speedcurve.com"], ["speedcurve"]],
  ["Akamai mPulse", "Akamai", "error-monitoring", "US", ["go-mpulse.net", "akstat.io"], ["akamai", "mpulse"]],

  // --- Anti-Bot / Fraud / Telemetry ---
  ["HUMAN Security (PerimeterX)", "HUMAN Security", "anti-bot", "US", ["perimeterx.net", "px-cdn.net", "px-cloud.net", "px-client.net", "pxchk.net"], ["human security", "perimeterx"]],
  ["DataDome", "DataDome", "anti-bot", "EU", ["datadome.co", "captcha-delivery.com"], ["datadome"]],
  ["Cloudflare Turnstile / Bot Mgmt", "Cloudflare", "anti-bot", "US", ["challenges.cloudflare.com"], ["cloudflare"]],
  ["Akamai infrastructure", "Akamai", "cdn-infra", "US", ["akam.net", "akamaized.net"], ["akamai"]],
  ["Arkose Labs", "Arkose Labs", "anti-bot", "US", ["arkoselabs.com", "funcaptcha.com"], ["arkose"]],
  ["hCaptcha", "Intuition Machines", "anti-bot", "US", ["hcaptcha.com"], ["hcaptcha"]],
  ["FingerprintJS", "Fingerprint", "anti-bot", "US", ["fpjs.io", "fpnpmcdn.net", "fpcdn.io"], ["fingerprintjs", "fingerprint"]],
  ["Sift", "Sift", "anti-bot", "US", ["siftscience.com", "sift.com"], ["sift"]],
  ["Forter", "Forter", "anti-bot", "US", ["forter.com"], ["forter"]],
  ["Riskified", "Riskified", "anti-bot", "US", ["riskified.com"], ["riskified"]],
  ["ThreatMetrix", "RELX (LexisNexis)", "anti-bot", "UK", ["online-metrix.net"], ["threatmetrix", "lexisnexis"]],
  ["Stripe Fraud / Radar", "Stripe", "anti-bot", "US", ["m.stripe.network", "js.stripe.com", "r.stripe.com"], ["stripe"]],

  // --- Common CDNs / Infrastructure ---
  ["Cloudflare CDN", "Cloudflare", "cdn-infra", "US", ["cdnjs.cloudflare.com", "cloudflare.com"], ["cloudflare"]],
  ["Fastly", "Fastly", "cdn-infra", "US", ["fastly.net", "fastlylb.net"], ["fastly"]],
  ["jsDelivr", "Prospect One", "cdn-infra", "EU", ["cdn.jsdelivr.net"], ["jsdelivr"]],
  ["unpkg", "unpkg", "cdn-infra", "US", ["unpkg.com"], ["unpkg"]]
];

export const GLOBAL_ENTITY_CATALOG_V3: readonly EntityCatalogEntryV3[] = rows.map(
  ([entity, parentOrg, category, region, suffixes, aliases]) => ({ entity, parentOrg, category, region, suffixes, aliases })
);

type IndexedEntry = {
  matchedDomain: string;
  entity: string;
  parentOrg: string;
  category: ServiceCategoryV3;
  region: EntityRegionV3;
  aliases: readonly string[];
};

const domainIndex: Map<string, IndexedEntry> = new Map();
const entityAliasIndex: Map<string, readonly string[]> = new Map();
const curatedParentOrgLowerSet: Set<string> = new Set();
const curatedDottedParentOrgLowerSet: Set<string> = new Set();

// Check the entire catalog, not just the services observed in one visit.
// A mention of Google Fonts also contains "Google", even if Analytics
// was the only tracking service observed.
const aliasUses = new Map<string, number>();
for (const entry of GLOBAL_ENTITY_CATALOG_V3) {
  for (const name of new Set(entry.aliases ?? [entry.entity.toLowerCase()])) {
    aliasUses.set(name, (aliasUses.get(name) ?? 0) + 1);
  }
}

for (const entry of GLOBAL_ENTITY_CATALOG_V3) {
  const parentLower = entry.parentOrg.trim().toLowerCase();
  if (parentLower) {
    curatedParentOrgLowerSet.add(parentLower);
    if (parentLower.includes(".") && !parentLower.includes(" ")) {
      curatedDottedParentOrgLowerSet.add(parentLower);
    }
  }
  const aliases = entry.aliases ?? [entry.entity.toLowerCase()];
  // Keep named products such as HubSpot in their own right. Do not credit
  // the same word to a subsidiary such as Clearbit, or infer a product
  // solely from a reference to its owner.
  const service = entry.entity.split(" / ")[0].toLowerCase();
  const specific = aliases.filter(name =>
    aliasUses.get(name) === 1 && (name !== parentLower || (name === "awin" && service === "awin affiliate network") || service.startsWith(name + " ("))
  );
  if (!entry.entity.trim() || !parentLower || !entry.suffixes.length || entityAliasIndex.has(entry.entity)) {
    throw new Error(`Invalid or duplicate service name: ${entry.entity}`);
  }
  entityAliasIndex.set(entry.entity, [...new Set([service, ...specific])]);
  for (const suffix of entry.suffixes) {
    const normalized = normalizeHost(suffix);
    if (!normalized || normalized !== suffix || domainIndex.has(normalized)) {
      throw new Error(`Invalid or duplicate service domain: ${suffix}`);
    }
    domainIndex.set(normalized, {
      matchedDomain: normalized,
      entity: entry.entity,
      parentOrg: entry.parentOrg,
      category: entry.category,
      region: entry.region,
      aliases
    });
  }
}

/** Lowercased curated parent organization names that resemble a hostname (contain `.` with no space), e.g. `media.net`. */
export const CURATED_DOTTED_PARENT_ORGS_LOWER_V3: readonly string[] = [...curatedDottedParentOrgLowerSet].sort();

/** True when `parentOrg` is an identified corporate owner in the curated catalog. */
export function isKnownCuratedParentOrgV3(parentOrg: string): boolean {
  return curatedParentOrgLowerSet.has(parentOrg.trim().toLowerCase());
}

export const GLOBAL_ENTITY_CATALOG_V3_STATS = {
  entities: GLOBAL_ENTITY_CATALOG_V3.length,
  parentOrgs: new Set(GLOBAL_ENTITY_CATALOG_V3.map((e) => e.parentOrg)).size,
  domains: domainIndex.size,
  digest: sha256Hex(
    JSON.stringify(
      [...domainIndex.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([domain, v]) => [domain, v.entity, v.parentOrg, v.category, v.region, entityAliasIndex.get(v.entity)])
    )
  )
};

const archivedCatalogs = new Map<string, readonly (readonly [
  string, string, ServiceCategoryV3, EntityRegionV3, readonly string[], (readonly string[])?
])[]>([
  [PUBLISHED_CATALOG_DIGEST_V3, PUBLISHED_CATALOG_V3],
  [CATALOG_F4D55DB5_DIGEST, CATALOG_F4D55DB5]
]);
const archivedIndexes = new Map<string, Map<string, IndexedEntry>>();

export function hasEntityCatalogV3(digest: string): boolean {
  return digest === GLOBAL_ENTITY_CATALOG_V3_STATS.digest || archivedCatalogs.has(digest);
}

function lookupIndex(digest?: string) {
  if (digest === undefined || digest === GLOBAL_ENTITY_CATALOG_V3_STATS.digest) return domainIndex;
  const catalog = archivedCatalogs.get(digest);
  if (!catalog) return null;
  const cached = archivedIndexes.get(digest);
  if (cached) return cached;
  const index = new Map<string, IndexedEntry>();
  for (const [entity, parentOrg, category, region, suffixes, aliases = []] of catalog) {
    for (const matchedDomain of suffixes) {
      index.set(matchedDomain, { entity, parentOrg, category, region, matchedDomain, aliases });
    }
  }
  archivedIndexes.set(digest, index);
  return index;
}

/** The longest matching suffix wins. Never substitute a new catalog for an unknown one. */
export function lookupEntityV3(hostname: string, catalogDigest?: string): EntityAttributionV3 | null {
  const index = lookupIndex(catalogDigest);
  if (!index) return null;
  let candidate = normalizeHost(hostname);
  while (candidate) {
    const hit = index.get(candidate);
    if (hit) {
      return {
        entity: hit.entity,
        parentOrg: hit.parentOrg,
        category: hit.category,
        region: hit.region,
        confidence: "curated",
        matchedDomain: hit.matchedDomain
      };
    }
    const dot = candidate.indexOf(".");
    if (dot < 0) return null;
    candidate = candidate.slice(dot + 1);
  }
  return null;
}

/** Return policy-disclosure search aliases for a known entity name. */
export function entityPolicyAliasesV3(entityName: string): readonly string[] {
  return entityAliasIndex.get(entityName) ?? [entityName.toLowerCase()];
}

/**
 * Resolve attribution for a request domain:
 * 1. Curated global catalog match
 * 2. Fallback to Shields filter-list match (when matched by Brave Shields)
 */
export function attributeDomainV3(
  hostname: string,
  options?: { shieldsMatched?: boolean; registrableDomain?: string; catalogDigest?: string }
): EntityAttributionV3 | null {
  const curated = lookupEntityV3(hostname, options?.catalogDigest);
  if (curated) return curated;
  if (options?.shieldsMatched) {
    const domain = normalizeHost(options.registrableDomain ?? hostname) ?? hostname.toLowerCase();
    return {
      entity: domain,
      parentOrg: domain,
      category: "other",
      region: "GLOBAL",
      confidence: "shields-list",
      matchedDomain: domain
    };
  }
  return null;
}

/**
 * Whether an entity attribution identifies a corporate owner from the curated
 * catalog rather than a domain placeholder minted from a filter-list match
 * (including list-only CNAME attributions).
 */
export function hasIdentifiedCorporateOwnerV3(
  entity: Pick<EntityAttributionV3, "entity" | "parentOrg" | "confidence" | "matchedDomain">,
  targetDomain?: string,
  catalogDigest?: string
): boolean {
  if (entity.confidence === "shields-list") return false;
  if (entity.confidence === "cname-uncloaked") {
    const lookupTarget = targetDomain ?? entity.matchedDomain ?? entity.entity;
    return lookupEntityV3(lookupTarget, catalogDigest) !== null;
  }
  return entity.confidence === "curated";
}

/** Whether a service category counts as a tracking/behavioral/ad/identity service. */
export function isTrackingCategoryV3(category: ServiceCategoryV3): boolean {
  return isTrackingServiceCategoryV3(category);
}


function normalizeHost(host: string): string | null {
  const cleaned = host.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  return cleaned.length > 0 && cleaned.includes(".") ? cleaned : null;
}

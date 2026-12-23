// Blacklight's "GA Remarketing Audiences" signal: Google Analytics present AND the
// GA->DoubleClick sync host stats.g.doubleclick.net. Other *.g.doubleclick.net hosts
// (pubads/securepubads = publisher ads, cm = cookie matching) are NOT GA remarketing.
//
// Two host sets, because they support different sentences. A request to an
// Analytics collection host shows Analytics. A request to googletagmanager.com
// shows only the loader: it serves Tag Manager containers and the gtag.js
// library, and either can be configured with no Analytics tag at all. A saved
// report generalizes the path, so the two cannot be told apart from the row.
// The remarketing marker keeps Blacklight's wider rule (either host set plus
// the sync host); only the "Analytics was observed" wording needs the
// collection host.
export const GOOGLE_ANALYTICS_COLLECTION_HOST = /(^|\.)(google-analytics\.com|analytics\.google\.com)$/;
export const GOOGLE_TAG_MANAGER_HOST = /(^|\.)googletagmanager\.com$/;
export const DOUBLECLICK_REMARKETING_HOST = /(^|\.)stats\.g\.doubleclick\.net$/;
// A published report does not hold that name. The public sanitizer writes
// every <label>.g.doubleclick.net host, the sync host and the ad-serving hosts
// alike (securepubads, googleads, cm), as "{label}.{label}.doubleclick.net".
// So on a report that holds such a row the sync can be neither shown nor ruled
// out, and "no remarketing sync" is not something the row supports. Without
// such a row the sync is absent: it could only have appeared as one.
export const GENERALIZED_DOUBLECLICK_SUBHOST = /^\{label\}\.\{label\}\.doubleclick\.net$/;

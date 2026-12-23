# Interpreting v3 service labels

A catalog entry is a project classification. The longest matching host
suffix wins. The region and organization group related services for lookup.
Neither field establishes a data location, a legal relationship to the
visited site or the purpose of a request. Even two domains operated by the
same company can cross the scanner's registrable-domain boundary.

## How to check a label

1. Start with the report's host, matched suffix and confidence. Check the
   catalog digest in `provenance.engineVersions.entityCatalogDigest`.
2. Look at the individual row. A matching Brave list rule can contribute to
   the tracking count even when the service category is infrastructure.
   A blocked attempt and a response supplied by a service worker do not
   establish contact with the destination.
3. Check whether another host was contacted during a redirect. Some hops
   retain only the URL. Reconstruct them with the matching catalog. With
   an unknown catalog, keep the resulting uncertainty.
4. Compare the identification with the service's own documentation and
   the observed request. Report a disputed label with the redacted host,
   capture ID and supporting source. Keep private URLs out of public issues.

## Classification changes in sbl-v3.33.0

Reviewed December 23, 2026. The organization is a grouping for the product
or service. Group totals can change without any change in recipients.

- [Rubicon](https://www.rubicon.com/privacy-policy/) describes a waste and
  recycling service. Both current catalogs remove `rubicon.com` from Magnite
  and retain `rubiconproject.com`. The private catalog becomes
  `hand-curated-2026.12` with 145 suffixes. Earlier reports retain their
  declared identities.
- [Lotame](https://www.lotame.com/company/about-us/) belongs to Publicis
  Groupe. [Zeta Global acquired LiveIntent](https://investors.zetaglobal.com/news/news-details/2024/Zeta-Global-Completes-Acquisition-of-LiveIntent/default.aspx).
  [Didomi acquired Sourcepoint](https://www.didomi.io/blog/quarterly-product-update-summer-2025).
- [Outbrain changed its corporate name to Teads](https://investors.teads.com/news-releases/news-release-details/outbrain-completes-change-corporate-name-teads).
  Keep the two service labels distinct and group both under Teads.
- [Statsig's update](https://statsig.com/blog/openai-acquisition) and
  [Amplitude's announcement](https://www.amplitude.com/blog/amplitude-and-statsig-partnership)
  place the Statsig product with Amplitude. The product relationship
  is the basis for this grouping.
- [Mediascope documents its counter](https://metrix.mediascope.net/help/).
  Separate `tns-counter.ru` from Kantar.
- We could not substantiate the Epsilon label for `emxdgt.com`.
  [A third-party directory](https://www.netify.ai/resources/domains/emxdgt.com)
  suggests a different association but cannot establish current control.
  Leave the suffix unassigned. Disregard the old attribution in the WebMD
  redirect chain. The hop itself remains evidence.

The [previous table](../lib/v3/catalog-f4d55db5.ts) preserves all 469
suffixes and the exact policy terms used for those reports. Reconstruct
historical redirects with that digest. Compare names, organization groups
and tracking counts only within a catalog version.

## Classification changes in sbl-v3.23.0

- [Shopify's asset documentation](https://shopify.dev/docs/storefronts/themes/best-practices/performance/use-shopify-cdn)
  describes delivery through its CDN. The suffix `cdn.shopify.com` alone
  gives no basis for calling an asset an analytics event.
- Akamai documents [shared edge hostnames](https://techdocs.akamai.com/edge-hostnames/docs/edge-hn-terminology)
  and [DNS nameservers](https://www.akamai.com/blog/edge/edge-dns-secondary-implementation-order-of-operations-for-ns-zone).
  Use infrastructure labels for `akamaized.net` and `akam.net`. Keep
  [mPulse](https://techdocs.akamai.com/mpulse-boomerang/docs/mpulse-and-boomerang-blocked-as-tracker)
  separate.
- The [Chrome domain inventory](https://github.com/GoogleChrome/ip-protection/blob/main/Masked-Domain-List.md)
  corroborates several host associations, including Impact, Awin, Rakuten,
  Google, Meta and Pinterest. Its classifications do not establish what a
  particular request did. The project assigns its own functional categories.
  Broad platform and asset hosts no longer inherit a specific advertising
  label simply because their operator also offers advertising.
- [CJ](https://www.cj.com/about-affiliate-marketing), [Awin and ShareASale](https://www.awin.com/nordics/faqs),
  [Rakuten](https://global.rakuten.com/corp/about/company/global/), Impact
  and Criteo have separate entries. The old combined affiliate label and
  its Publicis attribution should be disregarded. On the December 17 NPR
  example this affects one Rakuten image request in the baseline.
- [SpeedCurve](https://www.speedcurve.com/blog/thanks-speedcurve/) is
  separate from Akamai. [Palo Alto Networks reported its acquisition of
  Embrace](https://www.sec.gov/Archives/edgar/data/1327567/000132756726000033/panw-20261031.htm).
  On the December 17 USA Today example this affects the SpeedCurve label
  in the GPC comparison visit.

The [active table](../lib/v3/entity-catalog.ts) has no per-entry reviewer
or review-date register. These selected sources support specific corrections.
The historical v1 and v2 review records apply only to those versions.

## Reproducing earlier observations

The [published v3 table](../lib/v3/published-catalog.ts) preserves the
suffixes and labels needed to verify the earlier digest. Its disputed
attributions remain in the original report files. Reader notices qualify
those claims. New measurements use the current table, which also binds the
effective policy-search names in the digest. Reports across different
catalogs cannot establish a change in catalog-dependent behavior.

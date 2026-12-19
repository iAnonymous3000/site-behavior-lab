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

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

## Dated sources in an investigation

The [source guide](../lib/v3/domain-sources.ts) has a separate role from
the entity catalog. It records which service or organization documented a
use of a domain on the review date. A fit requires an exact domain group.
It does not replace a catalog entry, identify a corporate parent, combine
groups or change any party, tracking or response count. Earlier visits can
predate the guide. A publisher’s current page can also change.

For example, [Google’s tag guide](https://developers.google.com/tag-platform/security/guides/csp?hl=en)
describes several uses of the same script host. Check the product route
and the event separately. The [Digital Analytics Program code](https://github.com/digital-analytics-program/gov-wide-code/blob/27c2f2a0533661db3d1a28f4b8c7e129d1c95840/README.md)
names a script under `digitalgov.gov`. [Digital.gov](https://digital.gov/guides/dap/)
names the agency providing that program. The registrable domain alone
cannot establish that the program ran on a particular page.

Open a destination in the investigation to see a 2xx example where one
exists, or an attempt when none was recorded. Inspect the actual evidence
before following an external reference. The page makes no background lookup.
Cited exports include source URLs and visit pointers. Reduced exports omit
both. An offline reader can consult `interpretation.domainGuide` in
[the methodology](https://sitebehavior.org/agents/methodology.json)
without sending the subject of the investigation to a lookup service.

## Checking a domain group

The first visit in each December 19, 2026 report puts these rows under
third-party requests. Each row in the selected group has a recorded HTTP
200 or 206. Visual resources include images, fonts, stylesheets and media.
The last two columns need not exhaust the group.

| Page | Final registrable domain | Rows in group | All third-party rows | Visual resources | Scripts |
| --- | --- | ---: | ---: | ---: | ---: |
| theguardian.com | guim.co.uk | 211 | 550 | 143 | 64 |
| bbc.com | bbci.co.uk | 161 | 394 | 85 | 73 |
| target.com | targetimg1.com | 111 | 301 | 26 | 74 |
| khanacademy.org | kastatic.org | 65 | 176 | 54 | 11 |

In the last example, 65 rows ended at one domain.
[Khan Academy’s access guide](https://support.khanacademy.org/hc/en-us/articles/203580580-Which-sites-domains-do-I-need-to-allow-so-my-students-can-access-all-of-Khan-Academy)
lists `kastatic.org` alongside services such as YouTube. This supports
a connection to the site’s operation. It leaves ownership and the purpose
of each request open. A static resource can still carry an identifier.
Keep the observed total intact. Any grouping by operator needs separate,
dated evidence for both the page and the specific service.

Reproduce these four groups offline in a checkout with the original
commit. The denominator is the recorded summary. The script counts
the selected rows independently. Its status check applies to these
four groups only. Other visits can include redirects, cached responses
and unconfirmed attempts.

```sh
python3 - <<'PY'
import json, subprocess

revision = "5d1f616e2ba1e5b27c38606128a4785a2dc5398f"
for suffix, domain in [
    ("7e37d1639a67ac390aa23a375ddcc311", "guim.co.uk"),
    ("288d3c6905aa34c76cc717c3a49e0a2f", "bbci.co.uk"),
    ("8bc8fca5af0e6984c4bb0af7dedb4e80", "targetimg1.com"),
    ("b4dbd6ac6ff2636b13225b9220879a35", "kastatic.org"),
]:
    path = f"public/v3/reports/20261219-{suffix}.json"
    report = json.loads(subprocess.check_output(["git", "show", f"{revision}:{path}"]))
    visit = report["leadArm"]
    rows = [r for r in visit["network"] if r["registrableDomain"] == domain]
    assert all(r["thirdParty"] and r["status"] in (200, 206) for r in rows)
    media = sum(r["resourceType"] in ("image", "font", "stylesheet", "media") for r in rows)
    scripts = sum(r["resourceType"] == "script" for r in rows)
    print(domain, len(rows), visit["summary"]["thirdPartyRequests"], media, scripts)
PY
```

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

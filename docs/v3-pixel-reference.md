# Checking advertising pixel evidence

This is the technical reference for direct Meta, TikTok and X requests
starting with `sbl-v3.38.0`. It describes the current scanner. The
[earlier labeling draft](calibration-prereg-drafts/labeling-protocol.md)
belongs to a different study. Its recorded protocol, predictions and
digests stay unchanged. Do not pool results across those definitions.

Use one request at one step of a visit as the unit. Record the platform,
visit, step and evidence location separately for each question. Use
**yes**, **no** or **unknown**. A request can be a yes for the first
question and unknown for both of the others.

## 1. Did the browser request a supported direct route?

Use a recorded HTTP or HTTPS request with a known method, hostname and
path. Compare the parsed hostname and path case-insensitively. Ignore
one final hostname dot. Accept the listed paths with or without one
trailing slash. A query cannot turn a neighboring path into a match.
Subdomains require a dot boundary. The method must be one listed below.

| Platform | Host, including subdomains unless specified | Method | Exact path before optional slash |
| --- | --- | --- | --- |
| Meta | `facebook.com` | GET or POST | `/tr` |
| TikTok | `analytics.tiktok.com`, `business-api.tiktok.com` | POST | `/api/v2/pixel`, `/api/v2/pixel/batch`, `/api/v2/pixel/track` |
| X | `analytics.twitter.com`, exact `t.co` | GET or POST | `/i/adsct`, `/1/i/adsct` |

For example, `GET www.facebook.com/tr/` qualifies even with no event
fields. `POST analytics.tiktok.com/api/v2/pixel/batch` qualifies.
GET on the same TikTok path, `/api/v2/pixel-settings`,
`/api/v2/pixel/config`, `/tr//`, a subdomain of `t.co`, HEAD and
OPTIONS do not qualify. A library download alone is a different request.

Distinguish a proposed request from a request received by the server.
A blocked attempt can have the right route. A missing method leaves a
route candidate unresolved. A message to another host can separately
match the Meta or TikTok **format** by its fields. Keep such matches
in a separate category. A format match does not establish a vendor
destination or server-side forwarding.

## 2. Did that request carry a recognized event?

Check the request's own admissible fields. Preserve the distinction
between a standard event and a generic custom label. Never fill a
missing event from a nearby request, page title or script.

| Platform | Example with recognizable event evidence | Insufficient by itself |
| --- | --- | --- |
| Meta | An `ev` value of `Purchase` | A pixel ID alone |
| TikTok | A supported JSON object with `event` equal to `Purchase` | The batch path alone |
| X | A positive `tw_sale_amount` or `tw_order_quantity` yields the Purchase label | A zero quantity or a tag ID |

An empty event list with incomplete inspection leaves event absence
unknown. A positive label can survive an unreadable field. It records
message content and cannot establish a real purchase. The scanner
keeps event categories and drops raw values. A stored aggregate may
lack the per-request detail needed to answer this question.

## 3. Did the same request have a successful response?

Require an attributable 2xx response in the same visit. Exclude local
answers, cache indications, service worker answers and blocked attempts.
An attributable 503 is an unsuccessful response. A missing response
is unknown. A redirect is a separate step. Never copy a 200 from the
end of the chain to a step that returned 302.

In a new scanner report a beacon group's `responseRequestId` can identify
one successful final request. It cannot prove delivery of every label
in that group. In an earlier recording, a 200 at the same hostname
alone cannot establish which message received it. A response cannot
establish storage, processing, intent or legal compliance.

## Reproduction and limits

The [route tests](../lib/v3-beacon-decoding.test.ts), [transport tests](../lib/v3-payload-coverage.test.ts)
and [reader tests](../lib/v3-findings.test.ts) use generated data or
saved evidence. The [decoder](../lib/v3/probes/beacons.ts) applies
additional format and field checks. These tests establish behavior on
those examples. They do not estimate detector accuracy.

For a new accuracy study, freeze the reference question, inclusion
rules, evidence available to reviewers and treatment of unknowns
before scoring. Have independent reviewers label admissible evidence
without the predictions, adjudicate disagreements separately and
publish denominators including unassessable cases. This document
does not authorize a study or resume the CNAME pilot.

# Security Policy

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/iAnonymous3000/site-behavior-lab/security/advisories/new)
for security issues or exposed data. Keep vulnerability details, personal
information, unlisted report IDs and links, tokens and sensitive URLs out
of public issues. Please give us time to fix or mitigate the problem before
public disclosure.

Include the affected revision or deployment, the observed impact and the
smallest safe reproduction you can provide. Use synthetic examples and
redact credentials. If a report exposes private information, tell us where
it appears without copying the sensitive content into the description.

We aim to acknowledge reports within a few days and to ship a fix or
mitigation as quickly as practical for a volunteer-maintained project.
For a disputed finding that contains no sensitive information, use the
[corrections process](https://sitebehavior.org/corrections/).

## Scope and acceptable use

Site Behavior Lab runs a browser against user-supplied URLs. Use it on
publicly reachable websites you own or have permission to test. Respect
refusals and challenges. Use a local fixture for testing resource limits
and failure handling. Do not put other people's information or the public
service at risk to demonstrate a problem.

## Areas of particular interest

**Network isolation.** The hosted scanner must refuse private, loopback,
link-local, metadata and other non-public destinations. The
[URL checks](lib/url-safety.ts) and [per-scan proxy](lib/public-scan-proxy.ts)
validate addresses and pin connections to public IPs. The Cloudflare
Containers deployment relies on this application boundary. Where supported,
enforce a separate outbound policy at the host or network layer. The
[CLI's local testing option](README.md#the-command-line) is limited to the
specified loopback host and port.

**Data exposure.** Check reports, previews, exports and logs. The
[v3 redactor](lib/v3/redaction.ts) removes URL credentials, query strings
and fragments and masks recognized sensitive strings. Reports omit cookie
and storage values. Hostnames, ordinary paths, names of cookies and storage
keys, and short policy quotes may remain visible. Redaction can miss data.
Never submit sensitive URLs.

Anyone with an unlisted report link can read it. On the public scanner,
live v3 shares expire after seven days with no share-count cap. Self-hosted
operators can [shorten the lifetime or cap new saves](docs/v3-share-retention.md).
Each share keeps its original deadline. Expiry stops access through the
scanner. Storage and PDF cleanup can occur later, and downloaded copies can
outlast the link. The public v3 sample and the historical v1/v2 directory
have [separate retention rules](https://sitebehavior.org/privacy/).

**Resource limits.** Report unexpected exhaustion of CPU, memory, storage,
browser contexts or network budgets. A v3 scan uses one slot. The public
scanner charges one token for the lead visit and one for each distinct
comparison that changes its conditions, up to three tokens. The
[limits](README.md#limits-you-should-know-before-depending-on-it) include
deadlines and caps on captured requests, proxy transactions, targets and
bytes. V3 allows Service Workers and marks request coverage partial when
their traffic may be missing.

## Protecting a deployment

- Set `SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN` or equivalent upstream
  authentication on private scanners, including development instances.
  Keep deployment secrets out of browser bundles and source control.
- Without a token, the default `SITE_BEHAVIOR_LAB_ALLOWED_ORIGIN=*` can
  allow another page open in your browser to initiate scans and read results
  from a reachable scanner, including one on `127.0.0.1`. Restrict the
  origin to your UI. Origin restrictions alone do not authenticate callers.
- For public access, require Turnstile, atomic quotas and edge abuse controls.
  The reference Worker charges minute and day quotas in Durable Object
  SQLite. The Node limits apply per process. Verify the actual scope of
  provider rules separately.
- Protect report storage and any shared metadata index. Verify retention,
  log handling, cleanup and access controls independently of application
  tests. Monitor both service health and gaps in scheduled checks.

See [configuration](docs/configuration.md) and the
[operations guide](docs/operations.md) for deployment requirements and
the limits of release verification.

import {
  PUBLIC_SUFFIX_ENGINE_VERSION,
  REDACTION_ALLOWLISTS_DIGEST,
  REDACTION_ALLOWLISTS_VERSION,
  REDACTION_VERSION
} from "./redaction-v2";
import {
  PUBLIC_STRING_POLICY_DIGEST,
  PUBLIC_STRING_POLICY_VERSION
} from "./redact-scan-report-v1";
import type { ObserverKind } from "./scan-report-v2";

/** Current producer identities. Builders and remediation must use one source. */
export const NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION =
  `redaction-v${REDACTION_VERSION}+${REDACTION_ALLOWLISTS_VERSION}:${REDACTION_ALLOWLISTS_DIGEST}+${PUBLIC_STRING_POLICY_VERSION}:${PUBLIC_STRING_POLICY_DIGEST}+${PUBLIC_SUFFIX_ENGINE_VERSION}+node-evidence-policy-v1+r2-http-status-compat-v1`;

export const PAGEGRAPH_R2_NORMALIZATION_VERSION =
  `redaction-v${REDACTION_VERSION}+${REDACTION_ALLOWLISTS_VERSION}:${REDACTION_ALLOWLISTS_DIGEST}+${PUBLIC_STRING_POLICY_VERSION}:${PUBLIC_STRING_POLICY_DIGEST}+${PUBLIC_SUFFIX_ENGINE_VERSION}+pagegraph-request-evidence-v2+r2-http-status-compat-v1`;

/**
 * Exact reviewed v3 identities that can be replayed through the v4 sanitizer.
 * This is intentionally not a regex: a self-declared or unreviewed v3
 * normalization must fail closed instead of being blessed by remediation.
 */
export const MIGRATABLE_REDACTION_V3_NORMALIZATIONS: Readonly<
  Record<ObserverKind, readonly string[]>
> = Object.freeze({
  "node-playwright": Object.freeze([
    "redaction-v3+allowlists-v2:042fbfccf7b914479b7100002c5f709b54314606840c4dde50fb2368e23c30e8+public-string-policy-v2:74f1170bbf38a2f85629fa612c01f5da3c0ab1d8f0042f4082eef21815db868c+tldts@7.4.3+node-evidence-policy-v1"
  ]),
  "pagegraph-import": Object.freeze([
    "redaction-v3+allowlists-v2:042fbfccf7b914479b7100002c5f709b54314606840c4dde50fb2368e23c30e8+public-string-policy-v2:74f1170bbf38a2f85629fa612c01f5da3c0ab1d8f0042f4082eef21815db868c+tldts@7.4.3+pagegraph-request-evidence-v1"
  ]),
  // Browser Run is a retired report producer. Its historical r1/r2 outputs
  // have no reviewed v3 replay identity and cannot be upgraded by inference.
  "browser-run-worker": Object.freeze([])
});

/**
 * Identities this generation has already published and retired without
 * remediating a single byte. Four kinds of change qualify, and nothing else.
 *
 * A WIDENING of the sanitizer's public-string vocabulary admits strings the
 * older pass replaced with a placeholder, so every report the older pass
 * produced is still a fixed point of the newer one. It keeps its own identity,
 * because it really was sanitized under the narrower vocabulary and a reader
 * comparing two reports must be able to see that.
 *
 * A public-suffix ENGINE refresh that provably admits the same strings also
 * qualifies, and only with the proof: the vocabulary is unchanged, so the
 * fixed-point property holds exactly when the new engine returns the same
 * registrable domain, suffix, and ICANN/private flags for every hostname the
 * published corpus and the reviewed allowlists contain. Verify that
 * differentially before adding the entry, never assume it from a patch-level
 * version bump.
 * For the closed 7.5.4 archive below, this proof covers the reports still
 * served. The writer and the last serving window both ended. No exception
 * for orphaning a live share is recorded or implied. A deployment retaining
 * any additional report must establish equivalence for it or remediate
 * before adopting that refresh.
 *
 * A public-suffix engine refresh that CAN remove strings from a served report qualifies
 * only as a recorded owner exception. An entry is not a readability guarantee:
 * the managed reader re-runs the current sanitizer over every stored
 * redaction-v4 r2 report whatever normalization it declares, so a stored report
 * holding a host whose redaction the new engine changes, or a registrable
 * domain it stored that the new engine redacts or recomputes differently,
 * fails closed. Such an entry needs, in its own comment, the complete set of host
 * shapes and stored-domain positions that stop being fixed points, the committed
 * corpus proof that none of them is published, the retention bound on the live
 * store, and the owner's acceptance of orphaning the stored reports that hold
 * one. Short of all four, remediate.
 *
 * A reviewed sanitizer NARROWING (a public-string rule that stops publishing
 * strings the older pass published) qualifies only as the same kind of
 * recorded owner exception, with the same caveat: every stored report holding
 * a removed string fails closed on read. It needs all of the following. The
 * rule is a reviewed table that feeds PUBLIC_STRING_POLICY_DIGEST, and
 * PUBLIC_STRING_POLICY_VERSION moves with it, so the narrowing is named in the
 * identity rather than hidden in a digest. The entry's comment enumerates every
 * string shape removed and every position each can occupy. The committed
 * corpus proof is re-derived: every committed report holding one is named, and
 * is removed in the same push by a privacy replacement (a redacted copy under
 * a new report ID with a corrections-ledger event; see
 * docs/corrections-ledger.md), so after that push none is published. The
 * comment states the retention bound on the live store and records the
 * owner's acceptance, with its date, of orphaning the stored reports that hold
 * one. The retired literal is pinned in the identity ledger test
 * (lib/r2-normalization-identity-ledger.test.ts), because nothing else fails
 * when this entry or its closed producer rows are missing. Short of all of
 * these, bump REDACTION_VERSION and remediate. A narrowing's move may also
 * admit strings; the entry then names each admitted constant, as a widening's
 * entry does, so a reader sees both directions of the change.
 *
 * Exact strings, never a pattern, for the same reason the v3 set is exact: an
 * unreviewed or self-declared identity must fail closed rather than be blessed
 * by inference. Outside those two recorded exceptions, only add an entry for a
 * change that cannot remove a string from the admitted set; anything that can
 * REQUIRES remediation instead.
 */
export const SUPERSEDED_R2_NORMALIZATIONS: Readonly<
  Record<ObserverKind, readonly string[]>
> = Object.freeze({
  "node-playwright": Object.freeze([
    // Archived at d36b970b. Replaying both suffix datasets over the
    // published files and reviewed catalogs yielded identical host
    // classifications. The reader still checks each report individually.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:cb72b53d117f52d37c8c77654d15465d6d0f4d365b9388d182507c09e69f1862+tldts@7.6.8+node-evidence-policy-v1+r2-http-status-compat-v1",
    // The v30 disclosures add fixed warnings to both public readers.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.6.8+node-evidence-policy-v1+r2-http-status-compat-v1",
    // The 2027-02 epoch retires tldts@7.5.4. The v1/v2 public writer was
    // retired in ac24536e. Production ran 3bcce3fb with that change by
    // 2026-12-03 23:48 UTC (deployment 47229516974, health 47230732489).
    // Its application TTL caps shares at seven days, so shares from the
    // retired writer had passed their serving window by December 11.
    // This is a bound on serving time. No live objects were inspected
    // and physical deletion is unverified.
    //
    // Archive proof at 4dc3831c: with 7.5.4 and 7.6.8, across all 2,114
    // public text files and the reviewed allowlists and catalogs, every
    // DNS host retained its registrable domain, public suffix and ICANN
    // and private flags. No published host or URL redaction changed. The
    // parser also changed how it treats tokens ending in numbers (e.g.
    // version strings). None of the differing tokens had a recognized
    // suffix under either engine.
    //
    // No exception to orphan shares is granted. Any deployment still
    // serving legacy shares must check and remediate them first. The raw
    // trie adds 173 rules, including 13 wildcards, and removes nine.
    // The current sanitizer still checks every redaction-v4 report.
    // A stored request, frame, cookie or script host can fail closed:
    // - an added suffix itself (me.bw, usercontent.me), or a direct
    //   child of a new wildcard (api.hercules.cloud), loses its boundary;
    // - every host under the removed xihuan TLD loses its boundary;
    // - a tenant under a removed private suffix (alice.leapcell.app)
    //   can now be generalized unless its label is allowlisted.
    // The requested and observed subjects also store the old registrable
    // domain. They can fail when that domain becomes a suffix or gets
    // generalized, even if the origin still reads. A request or CNAME
    // Shields tracker requires its domain and entity to match the domain
    // recomputed from the stored host, even for allowlisted labels.
    // In 1,917 synthetic probes across changed rules and their parents,
    // the reader and planner rejected 263/1,917 prior request fixed points,
    // 1,627/1,846 subjects and 1,690/1,857 trackers in each position.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.5.4+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the 2027-01 toolchain epoch, which moved the public-suffix
    // engine to tldts@7.5.4 under the same policy digest. This is the
    // recorded owner exception in the docblock above, not a widening: it
    // removes admitted strings. Unlike the two earlier engine moves, 7.5
    // changes code as well as the trie. tldts-core now ends a host at a
    // backslash, reads "\\" as "//", no longer refuses an input with ":/"
    // inside its path, query or fragment, returns no host for javascript:,
    // trims trailing dots on the no-extraction path and reads "::" as an IP;
    // its new extraSuffixes option is off by default and unused here. The
    // trie grows from 10793 to 11222 rules: 463 added (19 ICANN, among them
    // ck, er, fk, jm, mm, np, pg, nom.br, sch.uk and seven Japanese city
    // names such as kawasaki.jp, most an exact rule beside an existing
    // wildcard; 444 private, 25 of them wildcards such as *.apps.grok.bot)
    // and 34 removed (the ICANN TLDs helsinki and juniper; 32 private: 25
    // replit.dev children and aliases121.com, gitapp.si, imagine-proxy.work,
    // imagine.diy, knightpoint.systems, oya.to and perspecta.cloud); no rule
    // changes section. The authoritative list is the rule diff between the
    // two tldts tries. Categories 1 to 4 are host strings (a request, cookie,
    // frame or script host); category 5 is a registrable domain the report
    // stores. By category, a host the 7.4.16 sanitizer published:
    // 1. equal to an added exact rule, ICANN or private, is now a suffix
    //    itself and stops being a fixed point: "kawasaki.jp", "ad.vn" and
    //    "abyme.dev" redact to "{invalid-host}". A host below such a rule
    //    stays a fixed point as a host string ("api.abyme.dev",
    //    "{label}.abyme.dev"), and a host beside a new exact rule that sits
    //    under its exception (www.ck) stays fixed too;
    // 2. under an added wildcard: the apex and every direct child are now
    //    suffixes, whether the child's label was allowlisted or generalized
    //    ("apps.grok.bot", "api.apps.grok.bot", "{label}.apps.grok.bot");
    //    deeper hosts stay fixed ("{label}.{label}.apps.grok.bot");
    // 3. under a removed ICANN TLD (helsinki, juniper): no host has a public
    //    boundary left, so every one stops being a fixed point
    //    ("api.helsinki");
    // 4. under a removed private rule: a label the older engine kept whole as
    //    part of the registrable domain is now generalized
    //    ("city.aliases121.com" becomes "{label}.aliases121.com",
    //    "myapp.aliases121.com" likewise). A host whose labels below the new
    //    registrable domain are all ones the allowlist keeps stays fixed
    //    ("api.aliases121.com");
    // 5. stored as a registrable domain the 7.4.16 engine computed is checked
    //    again under the new engine even where every host string above stays
    //    fixed. The scanned site's subject.requested and subject.observed
    //    fail when the new engine redacts the stored registrableDomain
    //    differently or finds no public host boundary in the stored origin: a
    //    site at or below an added exact rule (api.abyme.dev stored
    //    abyme.dev, now a suffix), at an added wildcard's apex or direct
    //    child, under a removed TLD, or under a removed rule with a label the
    //    new engine generalizes ("https://myapp.aliases121.com"). A scanned
    //    site keeps the allowlist exception under a removed rule
    //    (api.aliases121.com) and reads deeper than a direct child of an
    //    added wildcard ("https://{label}.{label}.apps.grok.bot", which
    //    stored grok.bot). The sanitizer throws unsafe-subject-identity,
    //    which the reader reports as redaction-not-idempotent and the
    //    remediation planner as unsupported-report-schema. The domain and
    //    entity of a Shields-list tracker are recomputed from the stored host
    //    it was matched on, in both positions that store one:
    //    evidence.requests[].tracker from the request's domain and
    //    evidence.cnameCloaks[].tracker from the cloak's cname
    //    (redactTrackerMatch). They fail when the new engine computes a
    //    different registrable domain for that stored host: at or below an
    //    added exact rule ("{label}.abyme.dev" no longer stores abyme.dev),
    //    anywhere under an added wildcard ("{label}.{label}.apps.grok.bot" no
    //    longer stores grok.bot), anywhere under a removed TLD, and anywhere
    //    under a removed private rule, allowlisted or not (every stored
    //    domain under aliases121.com recomputes to the bare apex). A request
    //    whose match fails publishes tracker null, so the reader and the
    //    planner report redaction-not-idempotent; a cloak whose match fails
    //    throws, so the reader reports redaction-not-idempotent and the
    //    planner unsupported-report-schema (sanitizer-rejected-evidence).
    // 6. Code paths: of 16 probes of the tldts-core change only the new city
    //    rules move a stored position (category 1). siteProfileKey moves for
    //    "ck" and "www.ck" (both now ck), and a host ending in a backslash
    //    now has a party domain at scan time; neither moves a stored string.
    // readManagedReport enters its fixed-point branch on the redaction
    // version alone, never the normalization, so every stored redaction-v4 r2
    // report of every era, not only 3a2328d7 ones, is re-redacted with the
    // new engine when read, and one holding a host in category 1 to 4, or a
    // stored registrable domain in category 5, fails closed instead of being
    // served. Read-time party grouping of a host kept whole under a changed
    // zone also follows the new engine.
    // Stored positions, measured: 5749 synthetic probes (the 497 changed
    // rules, each as the apex and under ten label shapes, the parent of each,
    // and the 16 code-path probes) were each placed in four stored positions
    // of a raw report (a request host, the scanned site, a request's
    // Shields-list tracker and a cloak's Shields-list tracker), sanitized by
    // the 7.4.16 engine, read back as a fixed point there through
    // readManagedReport and the remediation planner, and read again under
    // 7.5.4. Of the fixed points under 7.4.16, 260 of 5740 request hosts,
    // 1059 of 3888 scanned sites, 1099 of 3876 request trackers and 1099 of
    // 3876 cloak trackers stop being fixed points, all in the categories
    // above (1852 probes have no registrable domain under 7.4.16 and cannot
    // be stored as a site or a tracker; 21 probes at added rules, such as
    // ap-north-1.r.cloud.int.apple, are not fixed points under 7.4.16
    // either). No placement that 7.4.16 refused reads under 7.5.4.
    // Committed corpus: every host-like token and URL in every tracked text
    // file (56338 tokens and 6553 URLs from 3741 files, 2082 of them under
    // public/, the committed reports, their provenance sidecars and the index
    // included, and the allowlists and tracker catalogs) was run through
    // redactHostnameV2, publicRegistrableDomain, isExactPublicSuffixHost,
    // isGeneralizedPrivateSuffixTenantHost, partyRegistrableDomain,
    // siteProfileKey and redactUrlV2 under both engines. Nothing under
    // public/, in an allowlist or in a catalog moves; the 19 tokens and 2
    // URLs that differ are test fixtures, comments of this file and the
    // changelog and the 2026-10 epoch record. Run on 2026-11-17 at 6d9ec912
    // and on this tree, reports:remediate --check reports all 1029 reports
    // and sidecars current under each engine, and the two corpus-neutrality
    // snapshots are byte-identical across 1028 comparison reports (63cef2c0),
    // so every committed report stays a fixed point and no committed decision
    // moves.
    // Live store: the application stops serving a share at its 7-day expiry
    // and the bucket's reports-retention-backstop-8d rule deletes the
    // reports/ prefix at 8 days
    // (research/ops-receipts/r2-lifecycle-readback.json, recorded 2026-07-31;
    // read back with wrangler on 2026-09-30, enabled and unchanged). That
    // rule was not read back for this epoch. Exposure is bounded to reports
    // saved in the 8 days before the deploy that hold such a host or stored
    // domain. The owner accepted orphaning those reports instead of
    // remediating them on 2026-11-16, with the shape list above.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.4.16+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the node-detectors-v21 detector epoch, which admits one
    // dynamic scanner warning through a new isScannerWarning pattern
    // (scanner-warning-patterns-v10): the v1 line fingerprint-observer@10
    // writes for shared workers the scanner never reached that ended at once,
    // "The page started 1 shared worker that ended within 10 ms, before the
    // fingerprint observer could reach it, so whether it ran any code is not
    // known." and its counted plural (fingerprintSharedWorkersEndedAtOnceWarning
    // in lib/scan-runtime.ts). This pass replaced each with "[redacted
    // warning]"; its producer emitted neither. Nothing an older pass admitted
    // was removed: no fixed warning, table or other pattern moved, and the
    // public-suffix engine is unchanged, so every published report stays a
    // fixed point. A widening is not a policy revision, so
    // PUBLIC_STRING_POLICY_VERSION stays public-string-policy-v4 and only its
    // digest moves, through the hand-bumped pattern label alone.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:bc719d41df186ae38fdb34695df43780a816d32b41068a6107cd35035269844e+tldts@7.4.16+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the node-detectors-v15 detector epoch, which admits two
    // exact fixed scanner warnings, the v1 lines for a frame that
    // fingerprint-observer@7 read but whose canvas or font-measurement
    // evidence overflowed a bound (FINGERPRINT_CANVAS_EVIDENCE_BOUNDED_WARNING
    // and FINGERPRINT_CANVAS_FONT_EVIDENCE_BOUNDED_WARNING). This pass
    // replaced each with "[redacted warning]"; its producer emitted neither.
    // Nothing an older pass admitted was removed, the isScannerWarning
    // patterns are unchanged and the public-suffix engine is unchanged, so
    // every published report stays a fixed point. A widening is not a policy
    // revision, so PUBLIC_STRING_POLICY_VERSION stays public-string-policy-v4
    // and only its digest moves.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.16+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the 2026-10 toolchain epoch, which moved the public-suffix
    // engine to tldts@7.4.16 under the same policy digest. This is the
    // recorded owner exception in the docblock above, not a widening: it
    // removes admitted strings. tldts-core 7.4.16 differs from 7.4.13 only in
    // how its boolean expressions are parenthesized and in the CommonJS
    // interop helpers its compiler emits, and tldts changes only its suffix
    // trie: 11 rules added (2 wildcard, 9 exact, all private) and 2 removed
    // (alpha-myqnapcloud.com and dev-myqnapcloud.com, both private); no
    // ICANN, section, flag or exception rule moves. The authoritative list
    // is the rule diff between the two tldts tries. Categories 1 to 4 are
    // host strings (a request, cookie, frame or script host); category 5 is
    // a registrable domain the report stores. By category, a host the 7.4.13
    // sanitizer published:
    // 1. under one of the 2 removed rules stops being a fixed point when a
    //    label the older engine kept whole as part of the registrable domain
    //    is now generalized: "myapp.alpha-myqnapcloud.com" becomes
    //    "{label}.alpha-myqnapcloud.com" (so do "a.b.X", "cdn.myapp.X" and
    //    "myapp-1234.X"). A host whose labels below the new registrable
    //    domain are all ones the allowlist keeps stays fixed
    //    (api.alpha-myqnapcloud.com, www.dev-myqnapcloud.com). The bare apex
    //    was published as "{invalid-host}", a terminal marker, and stays so;
    // 2. that is a direct child of the wildcard-added *.compute.herokuapp.com
    //    zone stops being a fixed point, whether its label was generalized
    //    or allowlisted: "{label}.compute.herokuapp.com",
    //    "api.compute.herokuapp.com" and "www.compute.herokuapp.com" are now
    //    suffixes and redact to "{invalid-host}"; compute.herokuapp.com itself
    //    and deeper hosts stay fixed. The other wildcard,
    //    *.azure.databricksapps.com, moves nothing: databricksapps.com has no
    //    rule of its own and "azure" is not allowlisted, so the older engine
    //    published every such host as "{label}.{label}.databricksapps.com",
    //    which the new one leaves alone;
    // 3. below one of the 9 exact added rules STAYS a fixed point as a host
    //    string ("{label}.surge.sh", "api.glideos.app"). The same site as
    //    the scanned site fails (5);
    // 4. equal to one of those exact rules, now a suffix itself, stops being
    //    a fixed point for 6 of the 9 (glideos.app, hosted-by-files.com,
    //    iqhs.pl, site.hosting-cluster.nl, site.webhosting.be, surge.sh); the
    //    3 Databricks rules (aws.databricksapps.com, gcp.databricksapps.com,
    //    aws-gov.databricksapps.us) were published as
    //    "{label}.databricksapps.com" or ".us" and stay fixed;
    // 5. stored as a registrable domain the 7.4.13 engine computed is checked
    //    again under the new engine even where every host string above stays
    //    fixed. The scanned site's subject.requested and subject.observed fail
    //    when the new engine redacts the stored registrableDomain differently
    //    or finds no public host boundary in the stored origin: a site at or
    //    below one of the 6 rules in (4), which stored the rule itself as its
    //    registrable domain and now redacts to "{invalid-host}"; a
    //    non-allowlisted label under a removed rule
    //    ("myapp.alpha-myqnapcloud.com" becomes "{label}.alpha-myqnapcloud.com");
    //    and a site at a direct child of *.compute.herokuapp.com, whose stored
    //    compute.herokuapp.com stays fixed but whose origin host is now a
    //    suffix ("https://{label}.compute.herokuapp.com" and
    //    "https://api.compute.herokuapp.com" redact to "{invalid-url}"). A
    //    scanned site keeps the allowlist exception under a removed rule
    //    (api.alpha-myqnapcloud.com), and one at the Heroku zone's apex or
    //    deeper than a direct child
    //    ("https://{label}.{label}.compute.herokuapp.com") reads. The
    //    sanitizer throws unsafe-subject-identity, which the reader reports
    //    as redaction-not-idempotent and the remediation planner as
    //    unsupported-report-schema. The domain and entity of a Shields-list
    //    tracker are recomputed from the stored host it was matched on, in
    //    both positions that store one: evidence.requests[].tracker from the
    //    request's domain and evidence.cnameCloaks[].tracker from the cloak's
    //    cname (redactTrackerMatch). They fail when the new engine computes a
    //    different registrable domain for that stored host: at or below one
    //    of those 6 rules (the stored rule recomputes to null at the apex and
    //    to the host's own registrable domain below it: "{label}.surge.sh"
    //    no longer stores surge.sh); anywhere under a removed rule,
    //    allowlisted or not (every stored domain under alpha-myqnapcloud.com
    //    or dev-myqnapcloud.com recomputes to the bare apex); and anywhere
    //    under *.compute.herokuapp.com but its apex (a direct child recomputes
    //    to null, a deeper host to itself:
    //    "{label}.{label}.compute.herokuapp.com" no longer stores
    //    compute.herokuapp.com). A request whose match fails publishes
    //    tracker null, so the reader and the planner report
    //    redaction-not-idempotent; a cloak whose match fails throws, so the
    //    reader reports redaction-not-idempotent and the planner
    //    unsupported-report-schema (sanitizer-rejected-evidence). Only the
    //    apex compute.herokuapp.com keeps every stored position under the
    //    Heroku wildcard, and nothing under *.azure.databricksapps.com or the
    //    3 Databricks rules moves in any position: databricksapps.com is the
    //    stored registrable domain under both engines. The committed list
    //    snapshot carries host-blocking rules in one changed zone
    //    (||violation-*.surge.sh^$doc and three siblings), so the request
    //    position is live for a Surge document. A Surge, Glide or Heroku
    //    compute host is the likeliest live case.
    // readManagedReport enters its fixed-point branch on the redaction
    // version alone, never the normalization, so every stored redaction-v4 r2
    // report of every era, not only 344fdfdf ones, is re-redacted with the
    // new engine when read, and one holding a host in category 1, 2 or 4, or
    // a stored registrable domain in category 5, fails closed instead of
    // being served. Read-time party grouping of a host kept whole under a
    // changed zone also follows the new engine ({label}.surge.sh groups as
    // itself, no longer under surge.sh).
    // Committed corpus: every host-like token and URL in the 1029 committed
    // reports, their provenance sidecars, the index, the allowlists, the
    // tracker catalogs and every other tracked text file (30766 host tokens
    // and 5389 URLs) parses to the same domain, suffix and ICANN/private
    // flags and redacts to the same bytes under both engines; none falls
    // inside a changed rule's zone as a host or as one of the 3970 stored
    // registrable domains, each checked as a subject key and as a request or
    // cloak tracker domain (the committed reports carry 61 tokens at a
    // registrableDomain key and 59 at a cnameCloaks position, and store a
    // Shields-list tracker at 203 cnameCloaks positions over 13 domains and
    // at no request position, none in a changed zone), and
    // reports:remediate --check reports every report and sidecar current
    // under both engines, so every committed report stays a fixed point. Of
    // 117 synthetic probes around the changed rules (each of the 13 changed
    // rules as the apex and under eight label shapes), each placed in every
    // stored position of a raw report, sanitized by the 7.4.13 engine, proved
    // a fixed point there and read back through readManagedReport and the
    // remediation planner under 7.4.16: 19 of 117 published host strings, 67
    // of 115 stored subject keys, 78 of 115 request tracker domains and 78
    // of 115 cloak tracker domains stop being fixed points (the two removed
    // apexes store no registrable domain under 7.4.13); those are the shapes
    // above. Live store: the application stops serving a share at its 7-day
    // expiry and the bucket's reports-retention-backstop-8d rule deletes the
    // reports/ prefix at 8 days (research/ops-receipts/r2-lifecycle-readback.json;
    // the integrator read the rule back with wrangler for this epoch on
    // 2026-09-30, enabled and unchanged). Exposure is bounded to reports
    // saved in the 8 days before the deploy that hold such a host. Publishing this candidate is the
    // owner's acceptance of orphaning those reports instead of remediating
    // them, as the owner accepted for the 7.4.13 move; the epoch record
    // (docs/toolchain-epoch-2026-10.md) dates that push.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the node-detectors-v12 measurement epoch, which admits five
    // exact fixed scanner warnings this pass replaced with "[redacted
    // warning]", each the v1 line beside an r2 loss that withholds a claim:
    // the end-of-visit storage read failed or cut at its bounds
    // (STORAGE_SNAPSHOT_CAPTURE_LOSS_WARNING), observe mode's banner
    // visibility check left incomplete (CONSENT_BANNER_CHECK_INCOMPLETE_WARNING),
    // a privacy-policy link search that did not cover every link
    // (POLICY_LINK_SEARCH_INCOMPLETE_WARNING), CNAME candidates left past the
    // lookup bound (CNAME_CANDIDATES_OMITTED_WARNING), and a CNAME lookup that
    // failed (CNAME_LOOKUP_FAILED_WARNING). Its producer emitted
    // none of them. Nothing an older pass admitted was removed, the
    // isScannerWarning patterns are unchanged and the public-suffix engine is
    // unchanged, so every published report stays a fixed point. A widening is
    // not a policy revision, so PUBLIC_STRING_POLICY_VERSION stays
    // public-string-policy-v4 and only its digest moves.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the node-detectors-v11 measurement epoch, which admits two
    // strings. One is a fingerprint API token, "canvas.convertToBlob" (an
    // OffscreenCanvas export), in FINGERPRINT_EVENT_APIS and
    // CANVAS_READ_APIS: this pass generalized it to "other" in a v1 event
    // summary, refused an r2 event carrying it and dropped it from a canvas
    // detection's readApis. The other is one exact fixed scanner warning, the
    // v1 line for a worker realm the fingerprint observer could not read
    // (FINGERPRINT_WORKER_REALM_CAPTURE_LOSS_WARNING), which this pass
    // replaced with "[redacted warning]". Its producer emitted neither.
    // Nothing an older pass admitted was removed and the public-suffix engine
    // is unchanged, so every published report stays a fixed point. The epoch
    // admits both before any deploy, so this is its one widening entry; the
    // intermediate digest with the token alone was never deployed. A widening
    // is not a policy revision, so PUBLIC_STRING_POLICY_VERSION stays
    // public-string-policy-v4 and only its digest moves, as the v9 and v10
    // detector epochs' widenings kept public-string-policy-v3.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by public-string-policy-v4 (redaction v5), a reviewed NARROWING
    // recorded as the owner exception in the docblock above, which also admits
    // three warnings (below). REDACTION_VERSION stays 4 and the public-suffix
    // engine is unchanged. v4 stops publishing two kinds of string this pass
    // published:
    // 1. A registrable domain under a PSL private suffix whose tenant label
    //    (its leftmost label) matches PRIVATE_SUFFIX_TENANT_SHAPES: a dashed or
    //    underscored IPv4 address anywhere in the label, a label of 32+
    //    characters with at least five digit runs, or a segment (split on "-"
    //    and "_") that is a Unix timestamp in seconds or milliseconds (a 1 then
    //    9 or 12 digits), a 16+ digit run, a 16+ hex token holding digits and
    //    letters, or a 16+ alphanumeric token with at least three digit runs;
    //    an xn-- label is tested for the address shape only. That label
    //    now publishes as "{label}". Host positions: a request's URL and domain
    //    and its initiator, script and injecting URLs and domains; a cookie
    //    domain; a listener detection's third-party origins and a keystroke
    //    recipient; a CNAME cloak's host and target; the policy URL; the
    //    consent frame URL; a URL inside an admitted warning. Stored
    //    registrable-domain positions: a request's or cloak's tracker domain
    //    and, for a Shields-list match, its entity; the mentioned and
    //    unmentioned policy entities grounded in those; the subject's origin
    //    and registrable domain (admission now refuses such a site, and a
    //    stored one throws unsafe-subject-identity, which the reader reports
    //    as redaction-not-idempotent).
    // 2. A policy claim quote holding an email address; an "@" handle; an
    //    obfuscated address ("[at]" or "(at)" before a "[dot]"-joined or
    //    dotted domain, with any "[dot]"-joined local part); a URL with a
    //    scheme; a "www." host; a host with a path (labels may carry "_"); or
    //    any run of nine or more digits (seven or more after "+") with at most
    //    two separators between digits (whitespace, a parenthesis, ".", "/",
    //    "-", U+2010 to U+2015 or U+2212). That last shape is a phone number,
    //    but also a statute range joined by a dash or "/" such as
    //    1798.100-1798.199, or a date followed by a time such as
    //    "2024-01-01 12:00". Each span now publishes as "[redacted]" and the
    //    quote ends in the incomplete-quote marker, so the claim is kept but
    //    never checked.
    // The same move is also a WIDENING: v4 admits three exact fixed scanner
    // warnings this pass replaced with "[redacted warning]", the v1 lines for a
    // page that left the site before its state was read or while the input
    // probe ran, and for a window the page opened
    // (PAGE_LEFT_SUBJECT_BEFORE_STATE_WARNING, KEYSTROKE_PROBE_PAGE_LEFT_WARNING
    // and AUXILIARY_PAGE_REQUESTS_BLOCKED_WARNING). A v4 report can carry them
    // where this pass could not; no report this pass produced holds one, so
    // the widening orphans nothing.
    // Committed corpus: re-sanitizing every committed bundle changes exactly
    // two v1 Shields comparisons, 20260727-f378d41658184b8e1b014ae2e41b8541 and
    // 20260817-693b5bc1c455e1be2d0b42b4d8efa292, each holding two tenant hosts
    // that v4 publishes as "{label}.akamaihd.net". The same push replaces both
    // for privacy under new report IDs. None of the 244 committed quotes
    // changes, and no committed r2 report carries this identity. Live store:
    // the application stops serving a share at its 7-day expiry and the
    // bucket's reports-retention-backstop-8d rule deletes the reports/ prefix
    // at 8 days (research/ops-receipts/r2-lifecycle-readback.json), so exposure
    // is bounded to shares saved in the 8 days before the deploy that hold
    // such a string; the remediation Worker's dry run reports each as an
    // issue, never a rewrite. The owner accepted orphaning those shares
    // instead of remediating them on 2026-09-25.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:b40a333af90f0b6a7bd1e5c702edcd7ef768167bc811ae20272a6e993cb83d51+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the node-detectors-v10 measurement epoch, which admits four
    // exact fixed scanner warnings: the v1 listener-withheld disclosure
    // (LISTENER_DETECTION_WITHHELD_WARNING) and the input probe's
    // unread-request, incomplete-test and stopped-navigation lines
    // (KEYSTROKE_PROBE_REQUEST_UNREAD_WARNING,
    // KEYSTROKE_PROBE_TEST_INCOMPLETE_WARNING and
    // KEYSTROKE_PROBE_NAVIGATION_STOPPED_WARNING). Nothing an older pass
    // admitted was removed and the public-suffix engine is unchanged, so every
    // published report stays a fixed point.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the 2026-09 toolchain epoch, which moved the public-suffix
    // engine to tldts@7.4.13 under the same policy digest. This is the
    // recorded owner exception in the docblock above, not a widening: it
    // removes admitted strings. tldts-core 7.4.13 ships the same JavaScript as
    // 7.4.10 and tldts changes only its suffix trie: 94 rules added (6
    // wildcard, 88 exact) and 8 removed. The authoritative list is the rule
    // diff between the two tldts tries. Categories 1 to 4 are host strings
    // (a request, cookie, frame or script host); category 5 is a registrable
    // domain the report stores. By category, a host the 7.4.10 sanitizer
    // published:
    // 1. under one of the 8 removed rules stops being a fixed point when a
    //    label the older engine kept whole as part of the registrable domain
    //    is now generalized or moved: "myapp.adaptable.app" becomes
    //    "{label}.adaptable.app". A host whose labels below the new
    //    registrable domain are all ones the allowlist keeps stays fixed
    //    (api.adaptable.app, www.xnbay.com; not www.u2.xnbay.com, whose u2 is
    //    generalized). Below aivencloud.com only direct children fail as host
    //    strings, all of them, because *.aivencloud.com replaces it. The
    //    allowlist exception does not hold for a CNAME-cloak tracker domain,
    //    and the aivencloud one holds for neither stored position (5);
    // 2. that is a direct child of one of the 6 wildcard-added zones
    //    (*.eth.limo, *.eth.link, *.p.azurewebsites.net,
    //    *.cursorusercontent.com, *.builtwithrocket.new, *.aivencloud.com)
    //    stops being a fixed point: "{label}.eth.limo" is now a suffix and
    //    redacts to "{invalid-host}";
    // 3. below one of the 88 exact added rules STAYS a fixed point as a host
    //    string. Azure's newer default App Service hostnames sit under the 71
    //    added "<region>-01.azurewebsites.net" rules: the older engine
    //    already published them as "{label}.<region>-01.azurewebsites.net",
    //    which the new one reads as a registrable domain and leaves alone. The
    //    same app as the scanned site fails (5);
    // 4. equal to one of those exact rules, now a suffix itself, stops being
    //    a fixed point for 84 of the 88 (cloud.run, scw.site, the bare Azure
    //    region hosts, among others); the other 4 were published as
    //    "{label}.<parent>" and stay fixed;
    // 5. stored as a registrable domain the 7.4.10 engine computed is checked
    //    again under the new engine even where every host string above stays
    //    fixed. The scanned site's subject.requested and subject.observed
    //    registrableDomain fail when the new engine redacts them differently:
    //    a site below an exact added rule (87 of the 88; only vps.hrsn.net
    //    keeps hrsn.net) or deeper than a direct child under
    //    *.aivencloud.com. The sanitizer throws unsafe-subject-identity,
    //    which the reader reports as redaction-not-idempotent and the
    //    remediation planner as unsupported-report-schema. The domain and
    //    entity of a Shields-list tracker matched through a CNAME cloak fail
    //    when the new engine computes a different registrable domain for the
    //    stored target: below an exact added rule (again all but
    //    vps.hrsn.net), deeper than a direct child under a wildcard-added
    //    zone, or an allowlisted host under a removed rule (api.adaptable.app);
    //    the reader reports that as redaction-not-idempotent and the planner
    //    as unsupported-report-schema (sanitizer-rejected-evidence). A
    //    scanned site keeps the allowlist exception. A scanned App Service app
    //    on Azure's newer "<region>-01.azurewebsites.net" hostnames, or a
    //    scanned Cloud Run service, is the likeliest live case.
    // readManagedReport enters its fixed-point branch on the redaction
    // version alone, never the normalization, so every stored redaction-v4 r2
    // report of every era, not only cb7064 ones, is re-redacted with the new
    // engine when read, and one holding a host in category 1, 2 or 4, or a
    // stored registrable domain in category 5, fails closed instead of being
    // served. Read-time
    // party grouping of a host kept whole under a changed zone also follows
    // the new engine (api.cloud.run groups as itself, no longer under
    // cloud.run).
    // Committed corpus: every host-like token and URL in the committed
    // reports, their provenance sidecars, the index, the allowlists, the
    // tracker catalogs and every other tracked text file parses to the same
    // domain, suffix and ICANN/private flags and redacts to the same bytes
    // under both engines, and none falls inside a changed rule's zone as a
    // host or a stored registrable domain, so every committed report stays a
    // fixed point. Live store: the application
    // stops serving a share at its 7-day expiry and the bucket's
    // reports-retention-backstop-8d rule deletes the reports/ prefix at 8 days
    // (research/ops-receipts/r2-lifecycle-readback.json; the owner read the
    // rule back with wrangler for this epoch), so exposure is bounded to
    // reports saved in the 8 days before the deploy that hold such a host.
    // The owner accepted orphaning those reports instead of remediating them.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by node-detectors-v9, which admits the fingerprint
    // listener-attribution disclosure beside the unreadable-frame one. Only a
    // fixed scanner warning is added; nothing an older pass admitted was
    // removed, so every published report stays a fixed point.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:42735187d5a7121bacd36074418a138c64dfb0eb5575b5983a134398670e5384+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Catalog public-suffix metadata is now retained; prior admitted bytes stay unchanged.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:980a41d7ebd83e46269be8565bfa4547185d2282415884d39b7592752064df26+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1",
    // V1 probe disclosure widening; no previously admitted string is removed.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1",
    // First deployed v4 identity. Retired by scanner-warning-patterns-v4,
    // which widened only the fixed scanner-warning vocabulary.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:dbb6c25e0645a6a98c2290d562f931ccfe065cf0ab1feded4798920024d312a3+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by scanner-warning-patterns-v5, which admits the three consent
    // probe-failure disclosures that v4 replaced with "[redacted warning]".
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:6e87d9833c274788638c00887eb2dc1f3edd6e45ea5137ac07871279b24ec40b+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by scanner-warning-patterns-v6, which admits the unconfirmed
    // consent dispatch and the unsettled routed-request disclosures.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:5b1fd8d09fed5a91b2f1e3a395a2a5a6794fc879f05f9eaea1b00652542cf0bd+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by scanner-warning-patterns-v7, which admits the unreadable-frame
    // consent disclosure split out of "search-interrupted".
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:61319540712ac2cf0c4851669a5a2fddbe96305b885818269808bd5706632f3a+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the accuracy hardening release, which adds only controlled
    // scanner warnings to the admitted public vocabulary.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:68c36f5132e92c25d024a23e201f931304ff9527063ac622f622e5955682bf23+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by catalog-review-v3 / hand-curated-2026.08: the sanitizer's
    // reviewed historical-catalog list (a policy-digest input) gained the
    // closing 2026.07 identity, and the catalog additions only admit new
    // entity, category, and suffix strings. Nothing an older pass admitted
    // was removed, so every published report stays a fixed point.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:b68c7b0c0312d1ea5799aa491859ff88737e16da2791453b0936a9b4c14d62a7+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by scanner-warning-patterns-v8, which widens the HTTP status
    // disclosure to the full three-digit grammar the producer can emit
    // (LinkedIn's 999 and other out-of-band refusals previously became
    // "[redacted warning]") and admits the amended consent-arm interaction
    // disclosure alongside the sentence it replaces. Both changes only admit;
    // nothing an older pass admitted was removed, so every published report
    // stays a fixed point.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:ec263b9176229101c26212bf1cef8a04cdeb167777a2f8501a842b4eab53d0ae+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1",
    // Retired by the 2026-08-04 measurement epoch, which moved the public
    // suffix engine to tldts@7.4.10. The admitted public-string vocabulary is
    // byte-identical on both sides (the policy digest does not move), and
    // 7.4.10 is a data-only refresh of the suffix trie: parsing every
    // hostname-shaped string in the published corpus, the allowlists, and the
    // tracker catalog under both engines produced identical registrable
    // domains, suffixes, and ICANN/private flags, so no published report loses
    // an admitted string and every one stays a fixed point. The identity still
    // moves, because the engine that computed those domains is recorded
    // methodology and a reader comparing two reports must be able to see it.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1"
  ]),
  "pagegraph-import": Object.freeze([
    // Archived at d36b970b. Replaying both suffix datasets over the
    // published files and reviewed catalogs yielded identical host
    // classifications. The reader still checks each report individually.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:cb72b53d117f52d37c8c77654d15465d6d0f4d365b9388d182507c09e69f1862+tldts@7.6.8+pagegraph-request-evidence-v2+r2-http-status-compat-v1",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.6.8+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // The 2027-02 epoch retires the same archived engine as the Node row
    // above. PageGraph stores hosts and subjects without Shields matches.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.5.4+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by the 2027-01 toolchain epoch's move to tldts@7.5.4; see the
    // node-playwright entry. A PageGraph import records requests and a
    // subject and no Shields-list match (its rows carry no ad-block
    // identity), so of the positions listed there the host-string and
    // subject ones apply.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by node-detectors-v21's widening (the line for shared workers
    // that ended at once); see the node-playwright entry. A PageGraph import
    // records no fingerprint events and never emits the line, but the
    // public-string policy is shared by both observers.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:bc719d41df186ae38fdb34695df43780a816d32b41068a6107cd35035269844e+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by node-detectors-v15's widening (the two canvas evidence
    // lines); see the node-playwright entry. A PageGraph import records no
    // fingerprint events and never emits either line, but the public-string
    // policy is shared by both observers.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by the 2026-10 toolchain epoch's move to tldts@7.4.16; see the
    // node-playwright entry. A PageGraph import records requests and a
    // subject and no Shields-list match (its rows carry no ad-block
    // identity), so of the positions listed there the host-string and
    // subject ones apply.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by node-detectors-v12's widening (the storage-snapshot,
    // consent-banner-check, policy-link-search, CNAME-candidate and
    // CNAME-lookup warnings);
    // see the node-playwright entry. A PageGraph import emits none of them,
    // but the public-string policy is shared by both observers.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by node-detectors-v11's widening (the canvas.convertToBlob
    // token and the worker-realm fingerprint loss warning); see the
    // node-playwright entry. A PageGraph import records no fingerprint events
    // and never emits that warning, but the public-string policy is shared by
    // both observers.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by the public-string-policy-v4 narrowing; see the node-playwright
    // entry. A PageGraph import records no cookies, detections, consent or
    // policy, so of the positions listed there only the request, provenance,
    // warning and subject ones apply. No committed PageGraph report carries
    // this identity.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:b40a333af90f0b6a7bd1e5c702edcd7ef768167bc811ae20272a6e993cb83d51+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by the four warnings node-detectors-v10 admits; see the
    // node-playwright entry.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by the 2026-09 toolchain epoch's move to tldts@7.4.13; see the
    // node-playwright entry.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by node-detectors-v9's listener-attribution disclosure; see the
    // node-playwright entry.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:42735187d5a7121bacd36074418a138c64dfb0eb5575b5983a134398670e5384+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Catalog public-suffix metadata is now retained; prior admitted bytes stay unchanged.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:980a41d7ebd83e46269be8565bfa4547185d2282415884d39b7592752064df26+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:dbb6c25e0645a6a98c2290d562f931ccfe065cf0ab1feded4798920024d312a3+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:6e87d9833c274788638c00887eb2dc1f3edd6e45ea5137ac07871279b24ec40b+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:5b1fd8d09fed5a91b2f1e3a395a2a5a6794fc879f05f9eaea1b00652542cf0bd+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:61319540712ac2cf0c4851669a5a2fddbe96305b885818269808bd5706632f3a+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:68c36f5132e92c25d024a23e201f931304ff9527063ac622f622e5955682bf23+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:b68c7b0c0312d1ea5799aa491859ff88737e16da2791453b0936a9b4c14d62a7+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by scanner-warning-patterns-v8; see the node-playwright entry.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:ec263b9176229101c26212bf1cef8a04cdeb167777a2f8501a842b4eab53d0ae+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    // Retired by the tldts@7.4.10 public-suffix move; see the node-playwright entry.
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1"
  ]),
  "browser-run-worker": Object.freeze([])
});

export function currentR2NormalizationForObserver(observer: ObserverKind): string | null {
  if (observer === "node-playwright") return NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION;
  if (observer === "pagegraph-import") return PAGEGRAPH_R2_NORMALIZATION_VERSION;
  return null;
}

/**
 * True for an identity this generation ACCEPTS on already-published bytes: the
 * active one, or one it superseded (see SUPERSEDED_R2_NORMALIZATIONS). This
 * gates the declared identity only; each report must still be a fixed point of
 * the current sanitizer to be read. Producing a fresh report still requires
 * the active identity.
 */
export function isReadableR2Normalization(observer: ObserverKind, source: string): boolean {
  return (
    source === currentR2NormalizationForObserver(observer) ||
    SUPERSEDED_R2_NORMALIZATIONS[observer].includes(source)
  );
}

export const REDACTION_V3_TO_V4_NORMALIZATION_SUFFIX = "v3-to-v4-ip-port-title@1";

export function migratedR2NormalizationForV3(observer: ObserverKind, source: string): string | null {
  if (!MIGRATABLE_REDACTION_V3_NORMALIZATIONS[observer].includes(source)) return null;
  // Preserve the exact historical base. Replacing it with a fresh-producer
  // identity would falsely make a remediated tldts/list snapshot comparable
  // to a newly captured v4 run.
  return `${source}+${REDACTION_V3_TO_V4_NORMALIZATION_SUFFIX}`;
}

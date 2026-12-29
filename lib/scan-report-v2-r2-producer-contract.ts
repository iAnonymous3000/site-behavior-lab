import {
  DETECTOR_REGISTRY_DIGEST,
  DETECTOR_REGISTRY_VERSION,
  DETECTOR_VERSIONS,
  isDetectorReasonCode,
  isDetectorReasonForStatus
} from "./measurement-kernel";
import {
  DETECTOR_OBLIGATION_CONTRACT_VERSION,
  DETECTOR_OBLIGATION_REGISTRY_DIGEST
} from "./detector-obligations";
import { PHASE_OMISSION_CONTRACT_VERSION } from "./detector-phase-omission";
import { NODE_ADBLOCK_ENGINE_VERSION, NODE_SCANNER_METHODOLOGY_VERSION } from "./legacy-methodology";
import { MAX_RECORDED_REQUESTS } from "./scan-capture-contract";
import {
  NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION,
  PAGEGRAPH_R2_NORMALIZATION_VERSION
} from "./scan-report-v2-normalization";
import { canonicalJson } from "./scan-report-v2-fingerprints";
import { sha256Hex } from "./sha256";
import {
  SERVICE_ROLE_TAXONOMY_DIGEST,
  SERVICE_ROLE_TAXONOMY_VERSION
} from "./service-role";
import { trackerCatalogMetadata } from "./tracker-catalog";
import {
  DETECTOR_IDS,
  type DetectorId,
  type DetectorLedger,
  type DetectorStatus,
  type Toolchain
} from "./scan-report-v2";
import type { ScanRunV2R2 } from "./scan-report-v2-r2";

/** The same envelope for generated IDs at write time and managed readback. */
export function isOpaqueProducerToken(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

/**
 * Public-array ceilings are part of the producer identity, not merely memory
 * safeguards. Managed reads replay the limits pinned on the selected row so a
 * self-consistent forged report cannot claim evidence that producer did not
 * emit.
 */
export const NODE_R2_PUBLIC_LIMITS = Object.freeze({
  phases: 16,
  warnings: 64,
  requests: MAX_RECORDED_REQUESTS,
  cookieRecords: 1_000,
  cookieMutations: 2_000,
  storageRecords: 1_000,
  storageMutations: 2_000,
  fingerprintEvents: 1_000,
  fingerprintDetections: 256,
  cnameCloaks: 256,
  pixelEvents: 512,
  consentObservations: 32,
  policyClaims: 32,
  policyEntities: 100
});

export const PAGEGRAPH_R2_PUBLIC_LIMITS = Object.freeze({
  phases: 1,
  requests: MAX_RECORDED_REQUESTS
});

/**
 * The exact ceilings every epoch published so far ran under, pinned as
 * literals.
 *
 * A closed epoch must never follow NODE_R2_PUBLIC_LIMITS or
 * PAGEGRAPH_R2_PUBLIC_LIMITS: both derive `requests` from the live
 * MAX_RECORDED_REQUESTS, so raising the recording cap would silently restate
 * what those already-published reports were validated against. The values are
 * identical to the active ceilings today; the point is that they stop moving
 * when the active ones do.
 */
export const HISTORICAL_NODE_R2_PUBLIC_LIMITS_V1 = Object.freeze({
  phases: 16,
  warnings: 64,
  requests: 1_000,
  cookieRecords: 1_000,
  cookieMutations: 2_000,
  storageRecords: 1_000,
  storageMutations: 2_000,
  fingerprintEvents: 1_000,
  fingerprintDetections: 256,
  cnameCloaks: 256,
  pixelEvents: 512,
  consentObservations: 32,
  policyClaims: 32,
  policyEntities: 100
} satisfies Readonly<typeof NODE_R2_PUBLIC_LIMITS>);

export const HISTORICAL_PAGEGRAPH_R2_PUBLIC_LIMITS_V1 = Object.freeze({
  phases: 1,
  requests: 1_000
} satisfies Readonly<typeof PAGEGRAPH_R2_PUBLIC_LIMITS>);

/** Exact accountability epoch immediately before ServiceRole affected producer decisions. */
export const HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.0+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v1+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1";

/**
 * `gpc-worker-application-v2` named how the GPC arm treats Web Workers: the
 * signal is installed inside each worker realm over a DevTools session before
 * the worker's first statement, with a same-evaluation readback, and
 * unverifiable workers run and are disclosed. The v1 mechanism (route-boundary
 * source rewriting with local-scheme workers refused) was unnamed inside every
 * earlier methodology string, so only the revision carries a component.
 * `gpc-worker-application-v3` keeps that mechanism and revises its accounting:
 * attaches are tagged by the session they arrive on, and the disclosed loss is
 * checked against the browser's own record of the page's dedicated workers as
 * well as the page-side construction count.
 *
 * `consent-r2-v5` records a banner moment read from only some frames as lost
 * consent verification instead of an absent banner. `active-probe-v3` keeps a
 * navigation the probe aborts out of the request log and the probe's capture,
 * and aborts it as a cancelled navigation. Both stay in this suffix, where
 * their earlier revisions were declared; the probe revision also changes v1
 * request rows, and the same epoch's subject-validity-v4 advances the v1 base.
 *
 * `worker-fingerprint-v1` (node-detectors-v11) names how every arm treats the
 * page's workers for fingerprinting. The scanner's DevTools channel now holds
 * each dedicated worker of the measured page, nested ones included, paused
 * before its first statement in every arm, where only the GPC arm paused them
 * before, and installs the documents' own fingerprint observer there, after
 * the GPC installer in the GPC arm. Each worker streams its evidence back, is
 * read at the passive boundary and the final state read behind a DevTools
 * barrier, and counts only while its owner document is current. A dedicated
 * worker that cannot be read in full, one the browser reported that the
 * channel never reached, and every shared worker the channel sees the page
 * start are fingerprinting capture loss with their own v1 line. A visit whose
 * channel was never established sees no shared worker start, so it records
 * none. The earlier
 * methodologies observed no worker realm, so only this revision carries a
 * component. `gpc-worker-application-v3` does not move: its mechanism,
 * readback and loss definition are unchanged, and its installer runs first
 * in the same pause. The v1 base moves once for this epoch, through
 * fingerprint-surface-v2, which covers the worker realm too.
 */
export const NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION =
  `${NODE_SCANNER_METHODOLOGY_VERSION}+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+${SERVICE_ROLE_TAXONOMY_VERSION}+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1`;

/** Exact producer epoch attested by the reviewed Node r2/v3 corpus. */
export const HISTORICAL_NODE_R2_V3_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.0-request-method-v1+phase-kernel-v1+boundary-state-v1+consent-r2-v1+resource-budget-v1";
export const HISTORICAL_NODE_R2_V3_DETECTOR_REGISTRY_VERSION = "node-detectors-v2";
export const HISTORICAL_NODE_R2_V3_DETECTOR_REGISTRY_DIGEST =
  "1961b4197b649b6eb8028f95a9f2f6b28973b7427178b23e661017da7ed0c7c4";
export const HISTORICAL_NODE_R2_V3_ADBLOCK_ENGINE_VERSION = "adblock-rust-0.13.0";
export const HISTORICAL_NODE_R2_V3_DETECTOR_VERSIONS = Object.freeze({
  "fingerprint-heuristics": "fingerprint-observer@1",
  "keystroke-exfiltration": "synthetic-sentinel@1",
  "cname-uncloaking": "dns-cname-chain@1",
  "pixel-events": "pixel-request-decoder@1",
  "consent-banner": "consent-control-and-state@1",
  "privacy-policy": "policy-text-cross-check@1"
} satisfies Readonly<Record<DetectorId, string>>);
export const HISTORICAL_R2_2026_06_TRACKER_CATALOG = Object.freeze({
  source: "Hand-curated service catalog",
  version: "hand-curated-2026.06",
  entries: 133,
  digest: "b7d4991063310a81b56342ca7ad949723e785704326179e1658335d7af2f88cf"
} satisfies Toolchain["trackerCatalog"]);
export const HISTORICAL_NODE_R2_V3_TRACKER_CATALOG = HISTORICAL_R2_2026_06_TRACKER_CATALOG;

/**
 * Exact producer epoch for the already-published v4 normalization identities
 * retired by sanitizer-vocabulary widening. Git history pins each identity to
 * its pre-detector-accountability Node release.
 */
export const HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.61.1+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v1+proxy-traffic-v1+service-worker-block-v1";
export const HISTORICAL_NODE_R2_V4_PLAYWRIGHT_1_62_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.0+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v1+proxy-traffic-v1+service-worker-block-v1";
export const PRE_ACCOUNTABILITY_NODE_R2_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.0+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v1+proxy-traffic-v1+service-worker-block-v1";
export const HISTORICAL_NODE_R2_V4_DETECTOR_REGISTRY_VERSION = "node-detectors-v2";
export const HISTORICAL_NODE_R2_V4_DETECTOR_REGISTRY_DIGEST =
  "1961b4197b649b6eb8028f95a9f2f6b28973b7427178b23e661017da7ed0c7c4";
export const HISTORICAL_NODE_R2_V4_ADBLOCK_ENGINE_VERSION = "adblock-rust-0.13.2";
export const HISTORICAL_NODE_R2_V4_DETECTOR_VERSIONS = HISTORICAL_NODE_R2_V3_DETECTOR_VERSIONS;
export const HISTORICAL_NODE_R2_V4_TRACKER_CATALOG = HISTORICAL_NODE_R2_V3_TRACKER_CATALOG;

export const PRE_ACCOUNTABILITY_NODE_R2_DETECTOR_REGISTRY_VERSION = "node-detectors-v2";
export const PRE_ACCOUNTABILITY_NODE_R2_DETECTOR_REGISTRY_DIGEST =
  "4f4bf67ce216d0a5c173ae2d1a1ddb79bac3c7699c04e6900908350ee4f5bdc5";
export const PRE_ACCOUNTABILITY_NODE_R2_DETECTOR_VERSIONS = Object.freeze({
  "fingerprint-heuristics": "fingerprint-observer@1",
  "keystroke-exfiltration": "synthetic-sentinel@2",
  "cname-uncloaking": "dns-cname-chain@2",
  "pixel-events": "pixel-request-decoder@2",
  "consent-banner": "consent-control-and-state@2",
  "privacy-policy": "policy-text-cross-check@2"
} satisfies Readonly<Record<DetectorId, string>>);

export const HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_REGISTRY_VERSION =
  "node-detectors-v3";
export const HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_REGISTRY_DIGEST =
  "ad2971a6c3eff3a0ba537529ba91cb28686a5101bf2f2c290e47c176cd23c38b";
export const HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_VERSIONS = Object.freeze({
  "fingerprint-heuristics": "fingerprint-observer@1",
  "keystroke-exfiltration": "synthetic-sentinel@3",
  "cname-uncloaking": "dns-cname-chain@3",
  "pixel-events": "pixel-request-decoder@3",
  "consent-banner": "consent-control-and-state@2",
  "privacy-policy": "policy-text-cross-check@3"
} satisfies Readonly<Record<DetectorId, string>>);
export const HISTORICAL_ACCOUNTABILITY_V1_PAGEGRAPH_R2_NORMALIZATION_VERSION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:b68c7b0c0312d1ea5799aa491859ff88737e16da2791453b0936a9b4c14d62a7+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1";
export const HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_NORMALIZATION_VERSION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:b68c7b0c0312d1ea5799aa491859ff88737e16da2791453b0936a9b4c14d62a7+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1";
export const HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_TRACKER_CATALOG = Object.freeze({
  source: "Hand-curated service catalog",
  version: "hand-curated-2026.07",
  entries: 137,
  digest: "7cade02ae20c3bb88e28e0de1135ef63c48f586e7196de3c02c13478f70c95bc"
} satisfies Toolchain["trackerCatalog"]);
/**
 * The exact Brave snapshot every epoch from 2026-07-25 to the tldts@7.4.9
 * identity published under.
 *
 * Pinned as a literal, and every closed row below names THIS constant rather
 * than NODE_R2_CURRENT_ADBLOCK_IDENTITY: the current identity moves with each
 * list refresh, so a row that followed it would silently restate which snapshot
 * those already-published reports were measured against. The id of each such
 * row names the snapshot date for the same reason.
 */
export const HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-07-25T14:05:35.223Z",
  manifestDigest: "34a785b40cef51a78901561747aa8e1649acdbde8f74370c80bae58e694e187b",
  engineVersion: "adblock-rust-0.13.2"
} satisfies NonNullable<Toolchain["adblock"]>);
export const HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_ADBLOCK_IDENTITY =
  HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY;
export const HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_PUBLIC_LIMITS =
  HISTORICAL_NODE_R2_PUBLIC_LIMITS_V1;
export const HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_OBLIGATIONS = Object.freeze({
  version: "detector-obligations-v1",
  digest: "fb8bd07786fdb71c02ffdf1eca40a73b8974c691c6d4ef3c89230ad5314c22a3"
});

/**
 * Exact producer epoch of the two closed ServiceRole-taxonomy normalization
 * identities: ec26 (opened by catalog-review-v3 on 2026-08-01, closed by
 * scanner-warning-patterns-v8) and the 6c78 identity that followed it under
 * tldts@7.4.9 (closed by the 2026-08-04 measurement epoch). Those two eras
 * differ only in the sanitizer identity; they ran the same Playwright 1.62.0
 * methodology, detector registry, catalogs, and taxonomy, so they share this
 * field set. Every value is a pinned literal: a closed epoch must never follow
 * an ACTIVE constant, or a later move silently rewrites what these reports were
 * validated against.
 */
export const HISTORICAL_SERVICE_ROLE_V1_NODE_R2_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.0+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v1+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1";
export const HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_REGISTRY_VERSION = "node-detectors-v4";
export const HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_REGISTRY_DIGEST =
  "100de91713270067dff4f5ecebeea61d330982c7a5aa33395bae3dd604adedd2";
export const HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_VERSIONS = Object.freeze({
  "fingerprint-heuristics": "fingerprint-observer@1",
  "keystroke-exfiltration": "synthetic-sentinel@3",
  "cname-uncloaking": "dns-cname-chain@4",
  "pixel-events": "pixel-request-decoder@3",
  "consent-banner": "consent-control-and-state@2",
  "privacy-policy": "policy-text-cross-check@4"
} satisfies Readonly<Record<DetectorId, string>>);
export const HISTORICAL_R2_2026_08_TRACKER_CATALOG = Object.freeze({
  source: "Hand-curated service catalog",
  version: "hand-curated-2026.08",
  entries: 146,
  digest: "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
});
export const HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_OBLIGATIONS = Object.freeze({
  version: "detector-obligations-v1",
  digest: "fb8bd07786fdb71c02ffdf1eca40a73b8974c691c6d4ef3c89230ad5314c22a3"
});
export const HISTORICAL_SERVICE_ROLE_V1_NODE_R2_SERVICE_ROLE_TAXONOMY = Object.freeze({
  version: "service-role-taxonomy-v1",
  digest: "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
});

/**
 * Exact Node producer identity that published the 2026-08-04 Brave snapshot.
 * The normalization did not move during the list refresh, but this row is now
 * closed and therefore pins literal methodology and normalization values.
 */
export const HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1";
export const HISTORICAL_NODE_R2_2026_08_04_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v1+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1";
/** Exact method carried by the 2026-08-14 corpus before byte/count budget identities split. */
export const HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v1+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1";
/** Exact method carried by node-detectors-v4 immediately before PDF-policy support. */
export const HISTORICAL_DETECTOR_V4_RESOURCE_BUDGET_V2_NODE_R2_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1";
/**
 * Exact producer epoch of node-detectors-v5 (fingerprint-observer@2), the
 * single-day epoch that completed framework-wrapped visits and direct PDF
 * policies. Closed when bounded-stack attribution honesty revised the
 * fingerprint observer to @3: same methodology components as the v4 closing
 * row and the following v6 epoch, so the method string matches both, and only the
 * detector registry and detector versions separate these rows. Every value is
 * a pinned literal per this file's closed-epoch rule.
 */
export const HISTORICAL_DETECTOR_V5_NODE_R2_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1";
export const HISTORICAL_DETECTOR_V5_NODE_R2_DETECTOR_REGISTRY_VERSION = "node-detectors-v5";
export const HISTORICAL_DETECTOR_V5_NODE_R2_DETECTOR_REGISTRY_DIGEST =
  "65547960bf03ca7d6d7b8279aa8b5ffed3a995bed2f36a64535d4179743ce204";
export const HISTORICAL_DETECTOR_V5_NODE_R2_DETECTOR_VERSIONS = Object.freeze({
  "fingerprint-heuristics": "fingerprint-observer@2",
  "keystroke-exfiltration": "synthetic-sentinel@3",
  "cname-uncloaking": "dns-cname-chain@4",
  "pixel-events": "pixel-request-decoder@3",
  "consent-banner": "consent-control-and-state@2",
  "privacy-policy": "policy-text-cross-check@5"
} satisfies Readonly<Record<DetectorId, string>>);
export const HISTORICAL_R2_LISTS_2026_08_04_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-08-04T00:19:10.559Z",
  manifestDigest: "b2cf156c01921a699eda150d61b356364e7916b3cad30031732f36ea34632140",
  engineVersion: "adblock-rust-0.13.2"
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * Exact producer epoch of node-detectors-v6 under the ORIGINAL GPC worker
 * mechanism (deployed 2026-08-17 until gpc-worker-application-v2 revised how
 * the GPC arm treats Web Workers). The committed corpus holds no v6 report,
 * but live scans could publish under it during that window, so its rows stay
 * replayable. Same registry and detector versions as the following GPC epoch. No
 * detector's semantics moved, so ONLY the methodology component separates
 * these closed rows from the GPC pair, and the methodology literal here
 * must never gain the `gpc-worker-application-v2` suffix. Every value is a
 * pinned literal per this file's closed-epoch rule.
 */
export const HISTORICAL_DETECTOR_V6_NODE_R2_METHODOLOGY_VERSION =
  "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1";
export const HISTORICAL_DETECTOR_V6_NODE_R2_DETECTOR_REGISTRY_VERSION = "node-detectors-v6";
export const HISTORICAL_DETECTOR_V6_NODE_R2_DETECTOR_REGISTRY_DIGEST =
  "81866718b36e35239f0418cc543eee845660e686849da1b816d937a601c1528b";
export const HISTORICAL_DETECTOR_V6_NODE_R2_DETECTOR_VERSIONS = Object.freeze({
  "fingerprint-heuristics": "fingerprint-observer@3",
  "keystroke-exfiltration": "synthetic-sentinel@3",
  "cname-uncloaking": "dns-cname-chain@4",
  "pixel-events": "pixel-request-decoder@3",
  "consent-banner": "consent-control-and-state@2",
  "privacy-policy": "policy-text-cross-check@5"
} satisfies Readonly<Record<DetectorId, string>>);

/**
 * The snapshot the 2026-08-14 corpus refresh published under, retired the same
 * day when Brave's rules moved again.
 *
 * A closed row exists because reports were published against it: the 60 r2
 * reports committed in #144 carry this exact identity, and pointing the active
 * row at a newer digest without this would make every one of them unreadable
 * through the producer contract. Live reports and downloaded copies also
 * require closed rows, even when no report is retained in the committed corpus.
 */
export const HISTORICAL_R2_LISTS_2026_08_14_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-08-14T16:25:33.478Z",
  manifestDigest: "0f52cc524a8999a1022279aca74003ece9720f267bc678430727b7312d43f0ac",
  engineVersion: "adblock-rust-0.13.2"
} satisfies NonNullable<Toolchain["adblock"]>);

/** Restored deployed list windows, reconstructed from the exact source commits:
 * 362c041fdbc373ff12d0bd030ea5d6739a42c1a5 and
 * 79d5c43db3bf1eaf449070a01cf6e6567eee785d. */
export const HISTORICAL_R2_LISTS_2026_08_11_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists", lists: 31,
  fetchedAt: "2026-08-11T18:35:37.416Z",
  manifestDigest: "c16dadd4e9966e3c72e2dc6d29c6d2975f212a850563358043d57fcddd082a6e",
  engineVersion: "adblock-rust-0.13.2"
});
export const HISTORICAL_R2_LISTS_2026_08_14_EVENING_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists", lists: 31,
  fetchedAt: "2026-08-14T23:10:31.506Z",
  manifestDigest: "33313fb6103235af53051b55c3050c577b62beba8764891a4ec5646779e6129c",
  engineVersion: "adblock-rust-0.13.2"
});

/** Producer identity deployed through 232a9c6, before the approved v1 fixes. */
export const HISTORICAL_GPC_V2_NODE_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v2";
const HISTORICAL_GPC_V2_NODE_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1";
const HISTORICAL_GPC_V2_ADBLOCK = Object.freeze({
  "source": "Brave default ad-block lists",
  "lists": 31,
  "fetchedAt": "2026-08-15T05:18:29.332Z",
  "manifestDigest": "83cbcffc98c65083d7bd08e7c0224dfbb4360ba52a2c39a3345ca671051eb5c6",
  "engineVersion": "adblock-rust-0.13.2"
});
const HISTORICAL_PRE_V1_PAGEGRAPH_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1";

const NODE_V3_NORMALIZATION =
  "redaction-v3+allowlists-v2:042fbfccf7b914479b7100002c5f709b54314606840c4dde50fb2368e23c30e8+public-string-policy-v2:74f1170bbf38a2f85629fa612c01f5da3c0ab1d8f0042f4082eef21815db868c+tldts@7.4.3+node-evidence-policy-v1";
const NODE_V3_MIGRATED_NORMALIZATION = `${NODE_V3_NORMALIZATION}+v3-to-v4-ip-port-title@1`;
const PAGEGRAPH_V3_NORMALIZATION =
  "redaction-v3+allowlists-v2:042fbfccf7b914479b7100002c5f709b54314606840c4dde50fb2368e23c30e8+public-string-policy-v2:74f1170bbf38a2f85629fa612c01f5da3c0ab1d8f0042f4082eef21815db868c+tldts@7.4.3+pagegraph-request-evidence-v1";
const PAGEGRAPH_V3_MIGRATED_NORMALIZATION = `${PAGEGRAPH_V3_NORMALIZATION}+v3-to-v4-ip-port-title@1`;

const V4_NORMALIZATION_PREFIX =
  "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:";
// The public-suffix engine is part of the sanitizer identity, so these suffixes
// name the tldts@7.4.9 era specifically and must never be re-pointed at a newer
// engine: every identity built from them is closed.
const NODE_TLDTS_749_NORMALIZATION_SUFFIX =
  "+tldts@7.4.9+node-evidence-policy-v1+r2-http-status-compat-v1";
const PAGEGRAPH_TLDTS_749_NORMALIZATION_SUFFIX =
  "+tldts@7.4.9+pagegraph-request-evidence-v1+r2-http-status-compat-v1";

const NODE_DBB6_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}dbb6c25e0645a6a98c2290d562f931ccfe065cf0ab1feded4798920024d312a3${NODE_TLDTS_749_NORMALIZATION_SUFFIX}`;
const NODE_6E87_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}6e87d9833c274788638c00887eb2dc1f3edd6e45ea5137ac07871279b24ec40b${NODE_TLDTS_749_NORMALIZATION_SUFFIX}`;
const NODE_5B1F_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}5b1fd8d09fed5a91b2f1e3a395a2a5a6794fc879f05f9eaea1b00652542cf0bd${NODE_TLDTS_749_NORMALIZATION_SUFFIX}`;
const NODE_6131_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}61319540712ac2cf0c4851669a5a2fddbe96305b885818269808bd5706632f3a${NODE_TLDTS_749_NORMALIZATION_SUFFIX}`;
const NODE_68C3_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}68c36f5132e92c25d024a23e201f931304ff9527063ac622f622e5955682bf23${NODE_TLDTS_749_NORMALIZATION_SUFFIX}`;
const NODE_EC26_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}ec263b9176229101c26212bf1cef8a04cdeb167777a2f8501a842b4eab53d0ae${NODE_TLDTS_749_NORMALIZATION_SUFFIX}`;

const PAGEGRAPH_DBB6_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}dbb6c25e0645a6a98c2290d562f931ccfe065cf0ab1feded4798920024d312a3${PAGEGRAPH_TLDTS_749_NORMALIZATION_SUFFIX}`;
const PAGEGRAPH_6E87_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}6e87d9833c274788638c00887eb2dc1f3edd6e45ea5137ac07871279b24ec40b${PAGEGRAPH_TLDTS_749_NORMALIZATION_SUFFIX}`;
const PAGEGRAPH_5B1F_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}5b1fd8d09fed5a91b2f1e3a395a2a5a6794fc879f05f9eaea1b00652542cf0bd${PAGEGRAPH_TLDTS_749_NORMALIZATION_SUFFIX}`;
const PAGEGRAPH_6131_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}61319540712ac2cf0c4851669a5a2fddbe96305b885818269808bd5706632f3a${PAGEGRAPH_TLDTS_749_NORMALIZATION_SUFFIX}`;
const PAGEGRAPH_68C3_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}68c36f5132e92c25d024a23e201f931304ff9527063ac622f622e5955682bf23${PAGEGRAPH_TLDTS_749_NORMALIZATION_SUFFIX}`;
const PAGEGRAPH_EC26_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}ec263b9176229101c26212bf1cef8a04cdeb167777a2f8501a842b4eab53d0ae${PAGEGRAPH_TLDTS_749_NORMALIZATION_SUFFIX}`;

// The 6c78 digest under tldts@7.4.9. The following tldts@7.4.10
// epoch kept that policy digest and changed the engine component.
const NODE_6C78_TLDTS_749_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266${NODE_TLDTS_749_NORMALIZATION_SUFFIX}`;
const PAGEGRAPH_6C78_TLDTS_749_NORMALIZATION =
  `${V4_NORMALIZATION_PREFIX}6c78c05523e1f16c88264d0144af33587bd6dc11e04d337a6af2d58190639266${PAGEGRAPH_TLDTS_749_NORMALIZATION_SUFFIX}`;

const HISTORICAL_NODE_V7_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:980a41d7ebd83e46269be8565bfa4547185d2282415884d39b7592752064df26+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1";
const HISTORICAL_NODE_V7_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v2+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v2+active-probe-v2+auxiliary-context-block-v1";
// Exact producer used in production before the September filter refresh, and
// the production producer until node-detectors-v9. Declared here, above the
// methodology map that names it, so module evaluation never reads it early.
const HISTORICAL_NODE_V10_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:42735187d5a7121bacd36074418a138c64dfb0eb5575b5983a134398670e5384+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1";
const HISTORICAL_NODE_V10_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.2-request-method-v1-playwright-1.62.1+subject-validity-v3+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v2+active-probe-v2+auxiliary-context-block-v1";
// Exact normalization of the node-detectors-v9 production producer, closed by
// the 2026-09 toolchain epoch when the public-suffix engine moved from
// tldts@7.4.10 to tldts@7.4.13. That producer kept the v10 methodology above:
// node-detectors-v9 moved detectors and the admitted vocabulary, not a
// methodology component.
const HISTORICAL_NODE_V11_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1";
// Exact identity of the 2026-09 toolchain epoch's production producer
// (deployed from c8b189ac), closed by the node-detectors-v10 measurement
// epoch: subject-validity-v4, consent-r2-v5, gpc-worker-application-v3 and
// active-probe-v3 move the methodology, and four admitted warnings (the v1
// listener-withheld disclosure and the input probe's unread-request,
// incomplete-test and stopped-navigation lines) move the public-string policy
// digest.
const HISTORICAL_NODE_V12_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v3+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v4+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v2+active-probe-v2+auxiliary-context-block-v1";
const HISTORICAL_NODE_V12_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1";
// Exact identity of the node-detectors-v10 measurement epoch's producer
// (6c4698f7), closed by public-string-policy-v4, a reviewed narrowing that
// generalizes token-shaped private-suffix tenant labels and scrubs identifiers
// from policy quotes, and admits three fixed v1 warnings. Only the
// normalization moved there; the v14 producer kept this methodology literal,
// which node-detectors-v11 then retired by appending fingerprint-surface-v2
// to the base and worker-fingerprint-v1 to the r2 suffix.
const HISTORICAL_NODE_V13_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1";
const HISTORICAL_NODE_V13_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:b40a333af90f0b6a7bd1e5c702edcd7ef768167bc811ae20272a6e993cb83d51+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1";
// Exact normalization of the public-string-policy-v4 producer (89ae341f, the
// main and production tip when it closed), retired by node-detectors-v11,
// which admits the canvas.convertToBlob fingerprint token and the
// worker-realm fingerprint loss warning. That producer ran the v13
// methodology above and the frozen node-detectors-v10 fields.
const HISTORICAL_NODE_V14_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1";
// Exact identity of the node-detectors-v11 production producer with the
// September 21 lists, closed by the September 28 list adoption (captured at
// d8a9560e, and again at e287bc35, the next main commit, which changes only a
// test and moves no identity). Only the list snapshot moved there, so the
// normalization stayed active then and needed no superseded entry.
// node-detectors-v12 then closed the rest of that producer, its September 28
// list and no-list rows, under the same two literals, and retired the
// normalization: it admits five fixed v1 warnings (see the 63947670 entry in
// SUPERSEDED_R2_NORMALIZATIONS). The methodology literal is spelled out so the
// closed rows stay put when a later epoch moves it: the v15 to v28 rows all ran
// it, and the 2026-11 toolchain epoch retired it by moving its Playwright
// component from 1.63.0 to 1.64.1.
const HISTORICAL_NODE_V15_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1";
const HISTORICAL_NODE_V15_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.63.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";
// Exact methodology of the 2026-11 toolchain epoch (Playwright 1.64.1), spelled
// out so the two v29 rows stay put when a later epoch moves it. The
// node-detectors-v24 detector epoch closed those rows and kept this
// methodology: the v30 rows ran it too, and the 2026-12 toolchain epoch,
// which moved it, closed them to it.
const HISTORICAL_NODE_V29_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.3-request-method-v1-playwright-1.64.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";
// Exact methodology of the 2026-12 toolchain epoch (adblock-rust 0.13.5,
// Playwright 1.65.0), spelled out so the two v31 rows stay put when a later
// epoch moves it. The node-detectors-v25, v26 and v27 detector epochs each
// closed the live rows and kept this methodology: the v32, v33 and v34 rows
// ran it too, and the 2027-01 toolchain epoch, which moved it, closed the v34
// rows to it.
const HISTORICAL_NODE_V31_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.0+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";
// Exact normalization of the node-detectors-v12 production producer (f9d6c46e,
// the main and production tip when it closed), closed by the 2026-10 toolchain
// epoch when the public-suffix engine moved from tldts@7.4.13 to tldts@7.4.16
// under the same policy digest. That producer kept the v15 methodology above:
// node-detectors-v12 moved detectors, the obligations and the admitted
// vocabulary, not a methodology component, and the toolchain epoch moves
// neither the ad-block engine nor Playwright.
const HISTORICAL_NODE_V16_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.13+node-evidence-policy-v1+r2-http-status-compat-v1";
// Exact normalization of the 2026-10 toolchain producer (tldts 7.4.16), which
// node-detectors-v13 and node-detectors-v14 kept: the v17, v18 and v19 rows
// ran it. node-detectors-v15 retired it by admitting the two canvas evidence
// lines of fingerprint-observer@7, a widening, so it is superseded for both
// observers.
const HISTORICAL_NODE_V17_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.16+node-evidence-policy-v1+r2-http-status-compat-v1";
// Exact normalization of the node-detectors-v15 producer (the bc719d41 policy
// digest under tldts 7.4.16), which node-detectors-v16 to v20 kept: the v20 to
// v25 rows ran it. node-detectors-v21 retired it by admitting the line
// fingerprint-observer@10 writes for shared workers that ended at once, a
// widening, so it is superseded for both observers.
const HISTORICAL_NODE_V20_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:bc719d41df186ae38fdb34695df43780a816d32b41068a6107cd35035269844e+tldts@7.4.16+node-evidence-policy-v1+r2-http-status-compat-v1";
// Exact normalization of the node-detectors-v21 producer (the 3a2328d7 policy
// digest under tldts 7.4.16), which node-detectors-v22 and v23 and the 2026-11
// and 2026-12 toolchain epochs and node-detectors-v24, v25, v26 and v27 kept:
// the v26, v27 and v28 rows ran it under the v15 methodology, the v29 and v30
// rows name it under the Playwright 1.64.1 methodology, and the v31, v32, v33
// and v34 rows under the adblock-rust 0.13.5 and Playwright 1.65.0
// methodology. The 2027-01 toolchain epoch retired it by moving the
// public-suffix engine to tldts@7.5.4 under the same policy digest, the
// recorded owner exception, so it is superseded for both observers.
const HISTORICAL_NODE_V26_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.4.16+node-evidence-policy-v1+r2-http-status-compat-v1";
// Exact methodology and normalization of the 2027-01 toolchain producer
// (adblock-rust 0.13.5, Playwright 1.65.1; the 3a2328d7 policy digest under
// tldts 7.5.4), taken from the tables at 5dd5ff23 by executing them. All
// three v35 list rows and the no-list row retain these values.
const HISTORICAL_NODE_V35_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.5-request-method-v1-playwright-1.65.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";
const HISTORICAL_NODE_V35_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.5.4+node-evidence-policy-v1+r2-http-status-compat-v1";

const HISTORICAL_NODE_V36_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.7-request-method-v1-playwright-1.65.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";
const HISTORICAL_NODE_V36_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.6.8+node-evidence-policy-v1+r2-http-status-compat-v1";
const HISTORICAL_NODE_V37_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.7-request-method-v1-playwright-1.66.1+subject-validity-v4+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";

const HISTORICAL_NODE_V39_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:cb72b53d117f52d37c8c77654d15465d6d0f4d365b9388d182507c09e69f1862+tldts@7.6.8+node-evidence-policy-v1+r2-http-status-compat-v1";
const HISTORICAL_NODE_V39_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.7-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";
// v40 under the December 21 lists. The live v40 rows still name the same values.
const HISTORICAL_NODE_V40_NORMALIZATION = "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:cb72b53d117f52d37c8c77654d15465d6d0f4d365b9388d182507c09e69f1862+tldts@7.6.10+node-evidence-policy-v1+r2-http-status-compat-v1";
const HISTORICAL_NODE_V40_METHODOLOGY = "shields-request-context-v2-adblock-rust-0.13.11-request-method-v1-playwright-1.66.1+subject-validity-v5+detector-coverage-v2+fingerprint-surface-v2+phase-kernel-v2+boundary-state-v1+consent-r2-v5+resource-budget-v2+proxy-traffic-v1+service-worker-block-v1+detector-accountability-v1+service-role-taxonomy-v1+gpc-worker-application-v3+active-probe-v3+auxiliary-context-block-v1+worker-fingerprint-v1";

export const HISTORICAL_NODE_R2_V4_METHODOLOGIES_BY_NORMALIZATION: Readonly<
  Record<string, readonly string[]>
> = Object.freeze({
  [HISTORICAL_NODE_V39_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V39_METHODOLOGY]),
  [HISTORICAL_NODE_V36_NORMALIZATION]: Object.freeze([
    HISTORICAL_NODE_V36_METHODOLOGY, HISTORICAL_NODE_V37_METHODOLOGY
  ]),
  // Only v35 paired the 3a2328d7 policy with tldts@7.5.4.
  [HISTORICAL_NODE_V35_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V35_METHODOLOGY]),
  // The 3a2328d7 identity under tldts@7.4.16 closed when the 2027-01 toolchain
  // epoch moved the public-suffix engine to tldts@7.5.4. It ran under three
  // methodologies: the v15 methodology (the node-detectors-v21 to v23 rows),
  // the Playwright 1.64.1 methodology (the 2026-11 toolchain and
  // node-detectors-v24 rows) and the adblock-rust 0.13.5 and Playwright 1.65.0
  // methodology (the 2026-12 toolchain and node-detectors-v25 to v27 rows).
  [HISTORICAL_NODE_V26_NORMALIZATION]: Object.freeze([
    HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V29_METHODOLOGY,
    HISTORICAL_NODE_V31_METHODOLOGY
  ]),
  // The bc719d41 identity under tldts@7.4.16 closed when node-detectors-v21
  // admitted the line for shared workers that ended at once. The
  // node-detectors-v15 to v20 rows ran it, all under the one v15
  // methodology, which none of those epochs moved.
  [HISTORICAL_NODE_V20_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V15_METHODOLOGY]),
  // The 344fdfdf identity under tldts@7.4.16 closed when node-detectors-v15
  // admitted the two canvas evidence lines. The 2026-10 toolchain rows and
  // the node-detectors-v13 and v14 rows ran it, all under the one v15
  // methodology, which none of those epochs moved.
  [HISTORICAL_NODE_V17_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V15_METHODOLOGY]),
  // The 344fdfdf identity under tldts@7.4.13 closed when the 2026-10 toolchain
  // epoch moved the public-suffix engine to tldts@7.4.16. Only the
  // node-detectors-v12 rows ran it, all under the one v15 methodology, which
  // that epoch kept.
  [HISTORICAL_NODE_V16_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V15_METHODOLOGY]),
  // The 63947670 identity closed when node-detectors-v12 admitted five fixed
  // v1 warnings. Only the node-detectors-v11 production rows ran it (the
  // September 21 and September 28 list rows and the no-list row), all under
  // the one v15 methodology.
  [HISTORICAL_NODE_V15_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V15_METHODOLOGY]),
  // The 359b216f identity closed when node-detectors-v11 admitted the
  // canvas.convertToBlob token and the worker-realm fingerprint loss warning.
  // Only the public-string-policy-v4 rows ran it, all under the v13
  // methodology, which that producer kept.
  [HISTORICAL_NODE_V14_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V13_METHODOLOGY]),
  // The b40a333a identity closed when public-string-policy-v4 narrowed the
  // sanitizer. It was declared by the node-detectors-v10 epoch, whose rows
  // alone ran it, all under the one v13 methodology.
  [HISTORICAL_NODE_V13_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V13_METHODOLOGY]),
  // The cb7064 identity under tldts@7.4.13 closed when the node-detectors-v10
  // measurement epoch admitted the v1 listener-withheld disclosure and the
  // input probe's unread-request, incomplete-test and stopped-navigation
  // lines. Only the 2026-09 toolchain epoch's rows ran it, all under its one
  // methodology.
  [HISTORICAL_NODE_V12_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V12_METHODOLOGY]),
  // The cb7064 identity under tldts@7.4.10 closed when the 2026-09 toolchain
  // epoch moved the public-suffix engine to tldts@7.4.13. Only the
  // node-detectors-v9 rows ran it, all under the subject-validity-v3
  // methodology.
  [HISTORICAL_NODE_V11_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V10_METHODOLOGY]),
  // The 4273 identity closed when node-detectors-v9 admitted the fingerprint
  // listener-attribution disclosure. It ran the subject-validity-v2 catalog
  // suffix rows first and the subject-validity-v3 network-security rows after.
  [HISTORICAL_NODE_V10_NORMALIZATION]: Object.freeze([
    HISTORICAL_NODE_V7_METHODOLOGY,
    HISTORICAL_NODE_V10_METHODOLOGY
  ]),
  [HISTORICAL_NODE_V7_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_V7_METHODOLOGY]),
  [HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION]: Object.freeze([
    HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_DETECTOR_V4_RESOURCE_BUDGET_V2_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_DETECTOR_V6_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_GPC_V2_NODE_METHODOLOGY
  ]),
  [NODE_DBB6_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION]),
  [NODE_6E87_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION]),
  [NODE_5B1F_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION]),
  [NODE_6131_NORMALIZATION]: Object.freeze([HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION]),
  [NODE_68C3_NORMALIZATION]: Object.freeze([
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    HISTORICAL_NODE_R2_V4_PLAYWRIGHT_1_62_METHODOLOGY_VERSION
  ]),
  // The b68c identity closed when catalog-review-v3 widened the sanitizer's
  // reviewed historical-catalog list. Its era spans the pre-accountability and
  // accountability-v1 methodologies, matching its two frozen tuple families.
  [HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_NORMALIZATION_VERSION]: Object.freeze([
    PRE_ACCOUNTABILITY_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_NODE_R2_METHODOLOGY_VERSION
  ]),
  // The ec26 identity closed when scanner-warning-patterns-v8 widened the
  // status-disclosure grammar and the consent-arm disclosure. Its whole era
  // ran the first ServiceRole-taxonomy methodology.
  [NODE_EC26_NORMALIZATION]: Object.freeze([
    HISTORICAL_SERVICE_ROLE_V1_NODE_R2_METHODOLOGY_VERSION
  ]),
  // The 6c78 identity under tldts@7.4.9 closed when the 2026-08-04 measurement
  // epoch moved the public-suffix engine. It ran the same Playwright 1.62.0
  // ServiceRole methodology as ec26 throughout; the Playwright 1.62.1
  // methodology only ever ran under the tldts@7.4.10 identity.
  [NODE_6C78_TLDTS_749_NORMALIZATION]: Object.freeze([
    HISTORICAL_SERVICE_ROLE_V1_NODE_R2_METHODOLOGY_VERSION
  ])
});

export const HISTORICAL_NODE_R2_V3_SHADOW_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-07-12T16:37:07.373Z",
  manifestDigest: "db9450d318ab8b7eea2ac5cac540659290f75967dae688ae8ea23346057cedca",
  engineVersion: HISTORICAL_NODE_R2_V3_ADBLOCK_ENGINE_VERSION
} satisfies NonNullable<Toolchain["adblock"]>);

export const HISTORICAL_NODE_R2_V3_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-07-13T09:47:59.645Z",
  manifestDigest: "17d246aca749766d24266f98061bb05f9d88182529285a3472e57045663261a9",
  engineVersion: HISTORICAL_NODE_R2_V3_ADBLOCK_ENGINE_VERSION
} satisfies NonNullable<Toolchain["adblock"]>);

export const HISTORICAL_NODE_R2_V4_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-07-13T09:47:59.645Z",
  manifestDigest: "17d246aca749766d24266f98061bb05f9d88182529285a3472e57045663261a9",
  engineVersion: HISTORICAL_NODE_R2_V4_ADBLOCK_ENGINE_VERSION
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * The snapshot in `lib/adblock-wasm/brave-default-filters.meta.json`.
 *
 * MOVES WHEN BRAVE'S RULES MOVE, and a refresh must carry the new snapshot AND
 * this constant in one commit. The workflow regenerates the snapshot but must
 * never edit this literal: declaring a measurement identity is a human act.
 *
 * The comparison is `braveListMeasurementIdentity` on both sides, so a refetch
 * of byte-identical rules under a moved `fetchedAt` matches. Only `source`,
 * `lists`, `manifestDigest` and `engineVersion` decide identity. (An earlier
 * revision of this docblock said full-object equality including `fetchedAt`
 * made the scheduled job structurally unable to pass; #146 fixed that and the
 * claim outlived it.)
 *
 * A stale identity causes an unknown Node producer tuple. The managed
 * reader reports `producer-contract-mismatch`. The adoption test checks the
 * identity directly and `npm run lists:adoption` prints the replacement.
 *
 * Every outgoing production identity must be retained as a closed row,
 * regardless of the committed report count. `npm run lists:adoption` reminds
 * maintainers to preserve live-report and downloaded-copy compatibility.
 */
export const NODE_R2_CURRENT_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-12-28T16:52:36.167Z",
  manifestDigest: "3507175fa662de927ca5ab6eef1b2b17b1f09581ba4752340e26f66b63d93927",
  engineVersion: NODE_ADBLOCK_ENGINE_VERSION
} satisfies NonNullable<Toolchain["adblock"]>);

/** The v40 list identity at 9e5d58f6, before the December 28 adoption. */
export const HISTORICAL_R2_LISTS_2026_12_21_ADBLOCK_0_13_11_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-12-21T15:39:18.004Z",
  manifestDigest: "767196b5ff81f02a7c62ee0359a35180bd5da45717aa996818e2c9b461bce0c4",
  engineVersion: "adblock-rust-0.13.11"
} satisfies NonNullable<Toolchain["adblock"]>);

/** Exact copy from 0ce2096a, independent of all future list refreshes. */
export const HISTORICAL_R2_LISTS_2026_12_17_ADBLOCK_0_13_7_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-12-17T18:23:56.931Z",
  manifestDigest: "4e4618b4ee17ffb11d128f704541da5e3274a23dadb0e9a8c54b39295736efef",
  engineVersion: "adblock-rust-0.13.7"
} satisfies NonNullable<Toolchain["adblock"]>);

/** Frozen copy of the list snapshot published by the closing v4 detector epoch. */
export const HISTORICAL_R2_LISTS_2026_08_15_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-08-15T05:18:29.332Z",
  manifestDigest: "83cbcffc98c65083d7bd08e7c0224dfbb4360ba52a2c39a3345ca671051eb5c6",
  engineVersion: "adblock-rust-0.13.2"
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * Frozen copy of the September 7 list snapshot, as the node-detectors-v8
 * production rows published it. The live constant above keeps moving with
 * each adoption; this closed copy never does.
 */
export const HISTORICAL_R2_LISTS_2026_09_07_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-09-07T04:11:08.142Z",
  manifestDigest: "72487242a444a911e669f41ceda3571c0eed9758e93679d6f3d3cb851de5a41c",
  engineVersion: "adblock-rust-0.13.2"
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * Frozen copy of the September 21 list snapshot, as the node-detectors-v9
 * production rows published it under adblock-rust 0.13.2. The live constant
 * above derives its engine from NODE_ADBLOCK_ENGINE_VERSION, which the
 * 2026-09 toolchain epoch moved to adblock-rust-0.13.3; this closed copy
 * keeps the engine those reports were measured with.
 */
export const HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-09-21T12:45:16.395Z",
  manifestDigest: "7e42412ee50d641b83699aff20bb2d2151a36b5419121f7245ab0dec5b243a9f",
  engineVersion: "adblock-rust-0.13.2"
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * Frozen copy of the same September 21 snapshot under adblock-rust 0.13.3, as
 * the 2026-09 toolchain epoch's production rows published it, and after them
 * the node-detectors-v10 epoch's, the public-string-policy-v4 producer's and
 * the node-detectors-v11 producer's until the September 28 list adoption. The
 * live constant follows the next list adoption or engine move; this closed
 * copy never does.
 */
export const HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-09-21T12:45:16.395Z",
  manifestDigest: "7e42412ee50d641b83699aff20bb2d2151a36b5419121f7245ab0dec5b243a9f",
  engineVersion: "adblock-rust-0.13.3"
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * Frozen copy of the September 28 list snapshot under adblock-rust 0.13.3, as
 * the node-detectors-v11 production rows published it until node-detectors-v12
 * closed them, and every later list row through node-detectors-v17 until the
 * October 18 list adoption closed the last of them. The live constant follows
 * each adoption; this closed copy never does.
 */
export const HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-09-28T13:50:37.752Z",
  manifestDigest: "2e8c9278c65ff2872c7cefacf0ea485dba9c93bab01bdd954aeddabe49d49668",
  engineVersion: "adblock-rust-0.13.3"
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * Frozen copy of the October 18 list snapshot under adblock-rust 0.13.3, as
 * the node-detectors-v17 list row published it from the October 18 list
 * adoption until node-detectors-v18 closed it, and the node-detectors-v18 list
 * row after it until the October 19 list adoption closed that one. The live
 * constant follows each adoption; this closed copy never does.
 */
export const HISTORICAL_R2_LISTS_2026_10_18_ADBLOCK_0_13_3_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-10-18T18:25:24.776Z",
  manifestDigest: "01437eff7c7cecaee35b2d31aee0d67e447114b1dd6cfdeed4ec00c91af094fb",
  engineVersion: "adblock-rust-0.13.3"
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * Frozen copy of the October 19 list snapshot under adblock-rust 0.13.3, as
 * the node-detectors-v18 list row published it from the October 19 list
 * adoption until node-detectors-v19 closed it, and every later list row
 * through the node-detectors-v24 producer's, the v30 list row, which the
 * 2026-12 toolchain epoch closed when it moved the engine to adblock-rust
 * 0.13.5. The live constant follows each adoption and each engine move; this
 * closed copy never does.
 */
export const HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-10-19T13:08:56.937Z",
  manifestDigest: "25bef053aac3c343e99c5ae44836c6ce0550669a75cd7568bc95fda8a3d6f624",
  engineVersion: "adblock-rust-0.13.3"
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * Frozen copy of the October 19 list snapshot under adblock-rust 0.13.5, as
 * the 2026-12 toolchain producer's list row, the v31 list row, published it
 * until node-detectors-v25 closed it, as the v32 list row published it until
 * node-detectors-v26 closed that, and as the v33 list row published it until
 * the November 16 list adoption closed that one. The live constant follows
 * each adoption and each engine move; this closed copy never does.
 */
export const HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-10-19T13:08:56.937Z",
  manifestDigest: "25bef053aac3c343e99c5ae44836c6ce0550669a75cd7568bc95fda8a3d6f624",
  engineVersion: "adblock-rust-0.13.5"
} satisfies NonNullable<Toolchain["adblock"]>);

/**
 * Frozen copy of the November 16 list snapshot under adblock-rust 0.13.5, as
 * the v33 list row published it until node-detectors-v27 closed it, the v34
 * list row after it until the 2027-01 toolchain epoch closed that, and the v35
 * list row after that until the November 23 list adoption closed it. The live
 * constant follows each adoption and each engine move; this closed copy never
 * does.
 */
export const HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-11-16T15:57:59.448Z",
  manifestDigest: "b7bf174ee3b17c822dc7f6162cd9fbef6c0055dc702e067d2c2102bff1c475fd",
  engineVersion: "adblock-rust-0.13.5"
} satisfies NonNullable<Toolchain["adblock"]>);

/** The v35 list identity at 6f6cf958, before the December 12 adoption. */
export const HISTORICAL_R2_LISTS_2026_11_23_ADBLOCK_0_13_5_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-11-23T17:02:57.016Z",
  manifestDigest: "449e805ffa2c5f7dcf3d29c1a2d0a3639745ac3e53ab81235f53bd2d160a6038",
  engineVersion: "adblock-rust-0.13.5"
} satisfies NonNullable<Toolchain["adblock"]>);

/** The v35 snapshot at 4dc3831c. The same lists run under a different engine in v36. */
export const HISTORICAL_R2_LISTS_2026_12_12_ADBLOCK_0_13_5_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-12-12T10:51:01.393Z",
  manifestDigest: "4ed57f0a7ff1c31d7c276cab1d888f30388a87a8e9eb893a28288ddced6199d5",
  engineVersion: "adblock-rust-0.13.5"
} satisfies NonNullable<Toolchain["adblock"]>);

/** The same December 12 rules under the v36 engine at d3fb2328. */
export const HISTORICAL_R2_LISTS_2026_12_12_ADBLOCK_0_13_7_IDENTITY = Object.freeze({
  source: "Brave default ad-block lists",
  lists: 31,
  fetchedAt: "2026-12-12T10:51:01.393Z",
  manifestDigest: "4ed57f0a7ff1c31d7c276cab1d888f30388a87a8e9eb893a28288ddced6199d5",
  engineVersion: "adblock-rust-0.13.7"
} satisfies NonNullable<Toolchain["adblock"]>);

export const PAGEGRAPH_R2_DETECTOR_VERSION = "pagegraph-import-unsupported@1" as const;
export const PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION = "pagegraph-import-detectors@1" as const;
export const PAGEGRAPH_R2_METHODOLOGY_VERSION = "pagegraph-passive-import-r2@1" as const;

export const PAGEGRAPH_R2_EXPECTED_DETECTORS = Object.freeze(
  Object.fromEntries(
    DETECTOR_IDS.map((id) => [
      id,
      Object.freeze({
        version: PAGEGRAPH_R2_DETECTOR_VERSION,
        status: "unsupported" as const,
        reason: "unsupported"
      })
    ])
  ) as DetectorLedger
);

export const PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST = sha256Hex(
  canonicalJson({
    version: PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION,
    detectors: PAGEGRAPH_R2_EXPECTED_DETECTORS
  })
);

/**
 * The exact PageGraph producer identity every import published so far declared,
 * pinned as literals alongside its own frozen id list.
 *
 * PAGEGRAPH_R2_EXPECTED_DETECTORS follows the live DETECTOR_IDS, and the live
 * version constants and computed registry digest move with any future PageGraph
 * generation, so a closed row that aliased them would rewrite the ledger AND
 * the registry digest of every closed PageGraph row, silently restating what
 * those already-published imports were validated against. Nothing in the
 * committed corpus would catch it: the corpus holds no PageGraph bundle. Every
 * value below is a literal or derives only from literals, so it cannot move
 * with a later registry generation.
 */
export const HISTORICAL_PAGEGRAPH_R2_DETECTOR_VERSION = "pagegraph-import-unsupported@1";
export const HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION = "pagegraph-import-detectors@1";
export const HISTORICAL_PAGEGRAPH_R2_METHODOLOGY_VERSION = "pagegraph-passive-import-r2@1";

const HISTORICAL_PAGEGRAPH_R2_DETECTOR_IDS = Object.freeze([
  "fingerprint-heuristics",
  "keystroke-exfiltration",
  "cname-uncloaking",
  "pixel-events",
  "consent-banner",
  "privacy-policy"
]);

export const HISTORICAL_PAGEGRAPH_R2_EXPECTED_DETECTORS = Object.freeze(
  Object.fromEntries(
    HISTORICAL_PAGEGRAPH_R2_DETECTOR_IDS.map((id) => [
      id,
      Object.freeze({
        version: HISTORICAL_PAGEGRAPH_R2_DETECTOR_VERSION,
        status: "unsupported" as const,
        reason: "unsupported"
      })
    ])
  ) as DetectorLedger
);

/**
 * sha256Hex(canonicalJson({version, detectors})) over the two frozen values
 * above, pinned as a literal so no live input can move it. The guard test
 * recomputes it from those inputs and asserts this exact hex.
 */
export const HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST =
  "570dd008086e2ebbee8abfe96ff278c46f6f388bce6363ef3cfc3704bee8a321";

type DetectorRegistryIdentity = Readonly<{ version: string; digest: string }>;
type AdblockIdentity = Readonly<NonNullable<Toolchain["adblock"]>> | null;
type DetectorObligationIdentity = Readonly<{ version: string; digest: string }> | null;
type ServiceRoleTaxonomyIdentity = Readonly<{ version: string; digest: string }> | null;
type DetectorStatusContractVersion = "detector-status-v1" | "detector-status-v2";

export type NodeR2ProducerTuple = Readonly<{
  id: string;
  normalizationVersion: string;
  methodologyVersion: string;
  detectorRegistry: DetectorRegistryIdentity;
  detectorVersions: Readonly<Record<DetectorId, string>>;
  detectorStatusContractVersion: DetectorStatusContractVersion;
  detectorObligations: DetectorObligationIdentity;
  serviceRoleTaxonomy: ServiceRoleTaxonomyIdentity;
  trackerCatalog: Readonly<Toolchain["trackerCatalog"]>;
  adblockIdentity: AdblockIdentity;
  publicLimits: Readonly<typeof NODE_R2_PUBLIC_LIMITS>;
  phaseOmissionContractVersion: string;
  runtimeIdentity: Readonly<{
    sourceArtifactDigest: "absent";
    automation: "playwright-chromium";
    browserName: "chromium";
    headless: true;
    language: "matches-locale";
  }>;
}>;

export type PageGraphR2ProducerTuple = Readonly<{
  id: string;
  normalizationVersion: string;
  methodologyVersion: string;
  detectorRegistry: DetectorRegistryIdentity;
  detectors: DetectorLedger;
  trackerCatalog: Readonly<Toolchain["trackerCatalog"]>;
  adblockIdentity: null;
  publicLimits: Readonly<typeof PAGEGRAPH_R2_PUBLIC_LIMITS>;
  phaseOmissionContractVersion: null;
  runtimeIdentity: Readonly<{
    acquisition: "upload";
    automation: "brave-pagegraph";
    consent: "observe";
    shields: "off";
    keystrokeProbe: false;
    policyVisitProbe: false;
    verificationFacts: "absent";
  }>;
}>;

const HISTORICAL_REGISTRY = Object.freeze({
  version: HISTORICAL_NODE_R2_V4_DETECTOR_REGISTRY_VERSION,
  digest: HISTORICAL_NODE_R2_V4_DETECTOR_REGISTRY_DIGEST
});
const PRE_ACCOUNTABILITY_REGISTRY = Object.freeze({
  version: PRE_ACCOUNTABILITY_NODE_R2_DETECTOR_REGISTRY_VERSION,
  digest: PRE_ACCOUNTABILITY_NODE_R2_DETECTOR_REGISTRY_DIGEST
});
const HISTORICAL_ACCOUNTABILITY_V1_REGISTRY = Object.freeze({
  version: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_REGISTRY_VERSION,
  digest: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_REGISTRY_DIGEST
});
const ACTIVE_REGISTRY = Object.freeze({
  version: DETECTOR_REGISTRY_VERSION,
  digest: DETECTOR_REGISTRY_DIGEST
});
const ACTIVE_DETECTOR_VERSIONS = Object.freeze({ ...DETECTOR_VERSIONS });
const ACTIVE_DETECTOR_OBLIGATIONS = Object.freeze({
  version: DETECTOR_OBLIGATION_CONTRACT_VERSION,
  digest: DETECTOR_OBLIGATION_REGISTRY_DIGEST
});
const ACTIVE_SERVICE_ROLE_TAXONOMY = Object.freeze({
  version: SERVICE_ROLE_TAXONOMY_VERSION,
  digest: SERVICE_ROLE_TAXONOMY_DIGEST
});
const ACTIVE_TRACKER_CATALOG = Object.freeze({
  source: trackerCatalogMetadata.source,
  version: trackerCatalogMetadata.version,
  entries: trackerCatalogMetadata.entries,
  digest: trackerCatalogMetadata.digest
});
const NODE_RUNTIME_IDENTITY = Object.freeze({
  sourceArtifactDigest: "absent" as const,
  automation: "playwright-chromium" as const,
  browserName: "chromium" as const,
  headless: true as const,
  language: "matches-locale" as const
});
const PAGEGRAPH_RUNTIME_IDENTITY = Object.freeze({
  acquisition: "upload" as const,
  automation: "brave-pagegraph" as const,
  consent: "observe" as const,
  shields: "off" as const,
  keystrokeProbe: false as const,
  policyVisitProbe: false as const,
  verificationFacts: "absent" as const
});
const PAGEGRAPH_REGISTRY = Object.freeze({
  version: PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION,
  digest: PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST
});
const HISTORICAL_PAGEGRAPH_REGISTRY = Object.freeze({
  version: HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_VERSION,
  digest: HISTORICAL_PAGEGRAPH_R2_DETECTOR_REGISTRY_DIGEST
});

type NodeTupleFields = Pick<
  NodeR2ProducerTuple,
  | "detectorRegistry"
  | "detectorVersions"
  | "detectorStatusContractVersion"
  | "detectorObligations"
  | "serviceRoleTaxonomy"
  | "trackerCatalog"
  | "publicLimits"
  | "phaseOmissionContractVersion"
>;

const NODE_V3_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: HISTORICAL_REGISTRY,
  detectorVersions: HISTORICAL_NODE_R2_V3_DETECTOR_VERSIONS,
  detectorStatusContractVersion: "detector-status-v1",
  detectorObligations: null,
  serviceRoleTaxonomy: null,
  trackerCatalog: HISTORICAL_NODE_R2_V3_TRACKER_CATALOG,
  publicLimits: HISTORICAL_NODE_R2_PUBLIC_LIMITS_V1,
  phaseOmissionContractVersion: "phase-omission-v1"
});
const NODE_V4_FIELDS: NodeTupleFields = NODE_V3_FIELDS;
const PRE_ACCOUNTABILITY_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: PRE_ACCOUNTABILITY_REGISTRY,
  detectorVersions: PRE_ACCOUNTABILITY_NODE_R2_DETECTOR_VERSIONS,
  detectorStatusContractVersion: "detector-status-v1",
  detectorObligations: null,
  serviceRoleTaxonomy: null,
  // Frozen to the exact 2026.07 identity this epoch published under. This used to
  // alias ACTIVE_TRACKER_CATALOG, which was only correct while the active catalog
  // still WAS 2026.07; a catalog revision must never rewrite a closed epoch.
  trackerCatalog: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_TRACKER_CATALOG,
  publicLimits: HISTORICAL_NODE_R2_PUBLIC_LIMITS_V1,
  phaseOmissionContractVersion: "phase-omission-v1"
});
const HISTORICAL_ACCOUNTABILITY_V1_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: HISTORICAL_ACCOUNTABILITY_V1_REGISTRY,
  detectorVersions: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_VERSIONS,
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_DETECTOR_OBLIGATIONS,
  serviceRoleTaxonomy: null,
  trackerCatalog: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_TRACKER_CATALOG,
  publicLimits: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_PUBLIC_LIMITS,
  phaseOmissionContractVersion: "phase-omission-v2"
});
const HISTORICAL_SERVICE_ROLE_V1_REGISTRY = Object.freeze({
  version: HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_REGISTRY_VERSION,
  digest: HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_REGISTRY_DIGEST
});
const HISTORICAL_SERVICE_ROLE_V1_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: HISTORICAL_SERVICE_ROLE_V1_REGISTRY,
  detectorVersions: HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_VERSIONS,
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_OBLIGATIONS,
  serviceRoleTaxonomy: HISTORICAL_SERVICE_ROLE_V1_NODE_R2_SERVICE_ROLE_TAXONOMY,
  trackerCatalog: HISTORICAL_R2_2026_08_TRACKER_CATALOG,
  publicLimits: HISTORICAL_NODE_R2_PUBLIC_LIMITS_V1,
  phaseOmissionContractVersion: "phase-omission-v2"
});
const HISTORICAL_DETECTOR_V5_REGISTRY = Object.freeze({
  version: HISTORICAL_DETECTOR_V5_NODE_R2_DETECTOR_REGISTRY_VERSION,
  digest: HISTORICAL_DETECTOR_V5_NODE_R2_DETECTOR_REGISTRY_DIGEST
});
const HISTORICAL_DETECTOR_V5_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: HISTORICAL_DETECTOR_V5_REGISTRY,
  detectorVersions: HISTORICAL_DETECTOR_V5_NODE_R2_DETECTOR_VERSIONS,
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_OBLIGATIONS,
  serviceRoleTaxonomy: HISTORICAL_SERVICE_ROLE_V1_NODE_R2_SERVICE_ROLE_TAXONOMY,
  trackerCatalog: HISTORICAL_R2_2026_08_TRACKER_CATALOG,
  publicLimits: HISTORICAL_NODE_R2_PUBLIC_LIMITS_V1,
  phaseOmissionContractVersion: "phase-omission-v2"
});
const HISTORICAL_DETECTOR_V6_REGISTRY = Object.freeze({
  version: HISTORICAL_DETECTOR_V6_NODE_R2_DETECTOR_REGISTRY_VERSION,
  digest: HISTORICAL_DETECTOR_V6_NODE_R2_DETECTOR_REGISTRY_DIGEST
});
const HISTORICAL_DETECTOR_V6_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: HISTORICAL_DETECTOR_V6_REGISTRY,
  detectorVersions: HISTORICAL_DETECTOR_V6_NODE_R2_DETECTOR_VERSIONS,
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: HISTORICAL_SERVICE_ROLE_V1_NODE_R2_DETECTOR_OBLIGATIONS,
  serviceRoleTaxonomy: HISTORICAL_SERVICE_ROLE_V1_NODE_R2_SERVICE_ROLE_TAXONOMY,
  trackerCatalog: HISTORICAL_R2_2026_08_TRACKER_CATALOG,
  publicLimits: HISTORICAL_NODE_R2_PUBLIC_LIMITS_V1,
  phaseOmissionContractVersion: "phase-omission-v2"
});

/** Closed v7 identity: pixel decoding did not disclose unsupported bodies. */
const HISTORICAL_NODE_V7_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v7",
    "digest": "e019df75386c8f89584f5d14b4b191fa00f76a4ddb88f79a5875e7d07c72c89b"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@3",
    "keystroke-exfiltration": "synthetic-sentinel@4",
    "cname-uncloaking": "dns-cname-chain@4",
    "pixel-events": "pixel-request-decoder@4",
    "consent-banner": "consent-control-and-state@2",
    "privacy-policy": "policy-text-cross-check@6"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v1",
    "digest": "fb8bd07786fdb71c02ffdf1eca40a73b8974c691c6d4ef3c89230ad5314c22a3"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact shipped producer identity before catalog public-suffix metadata was retained.
const HISTORICAL_NODE_V8_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v8",
    "digest": "fcd25504e7d18811478b440fbd738a01cacfdb8e4811099edc5be62d84402947"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@3",
    "keystroke-exfiltration": "synthetic-sentinel@4",
    "cname-uncloaking": "dns-cname-chain@4",
    "pixel-events": "pixel-request-decoder@5",
    "consent-banner": "consent-control-and-state@2",
    "privacy-policy": "policy-text-cross-check@6"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v1",
    "digest": "fb8bd07786fdb71c02ffdf1eca40a73b8974c691c6d4ef3c89230ad5314c22a3"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v9 producer fields, frozen when the 2026-09 toolchain
// epoch closed the v11 rows. No detector moved in that epoch, so the closed
// v11 and v12 rows share them; node-detectors-v10 moved the keystroke detector
// and the registry, and the closed rows must never follow the live fields.
const HISTORICAL_NODE_V9_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v9",
    "digest": "b15c8281f0db49b91a46427ffee63e44bf7bbbfc0a9878069c2bb1098b6d4715"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@4",
    "keystroke-exfiltration": "synthetic-sentinel@4",
    "cname-uncloaking": "dns-cname-chain@4",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@2",
    "privacy-policy": "policy-text-cross-check@7"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v1",
    "digest": "fb8bd07786fdb71c02ffdf1eca40a73b8974c691c6d4ef3c89230ad5314c22a3"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v10 producer fields, frozen when public-string-policy-v4
// closed the v13 rows. No detector moved in that narrowing, so the v14 rows
// share them too; node-detectors-v11 then moved the fingerprint observer and
// the registry, and the closed rows keep these.
const HISTORICAL_NODE_V10_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v10",
    "digest": "6f8d32c39564e962b50e18ac72c414752154d533df1d1157131feed703e55657"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@4",
    "keystroke-exfiltration": "synthetic-sentinel@5",
    "cname-uncloaking": "dns-cname-chain@4",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@2",
    "privacy-policy": "policy-text-cross-check@7"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v1",
    "digest": "fb8bd07786fdb71c02ffdf1eca40a73b8974c691c6d4ef3c89230ad5314c22a3"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v11 producer fields, frozen when the September 28 list
// adoption closed the v15 list row. No detector moved in that adoption; the
// closed rows keep this copy now that node-detectors-v12 has moved four
// detector versions, the obligations and the registry, and every v15 row,
// both list snapshots and the no-list mode, shares it.
const HISTORICAL_NODE_V11_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v11",
    "digest": "80209bf72ba24bc29b3f3526fe4ed9cbc09c4e230fbdb3be0ad61092683ae22a"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@5",
    "keystroke-exfiltration": "synthetic-sentinel@5",
    "cname-uncloaking": "dns-cname-chain@4",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@2",
    "privacy-policy": "policy-text-cross-check@7"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v1",
    "digest": "fb8bd07786fdb71c02ffdf1eca40a73b8974c691c6d4ef3c89230ad5314c22a3"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v12 producer fields, frozen when the 2026-10 toolchain
// epoch closed the v16 rows. No detector moved in that epoch; the closed v16
// and v17 rows keep this copy now that node-detectors-v13 has moved the policy
// cross-check and the registry.
const HISTORICAL_NODE_V12_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v12",
    "digest": "30a670c81952b0bac4c9bf668867fbce6cb868e39b9ffd6a3970e3b605dcda88"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@6",
    "keystroke-exfiltration": "synthetic-sentinel@5",
    "cname-uncloaking": "dns-cname-chain@5",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@8"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v2",
    "digest": "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v13 producer fields, frozen when node-detectors-v14
// closed the v18 rows. They differ from the v12 copy only in the registry and
// the privacy-policy cross-check; the closed v18 rows keep this copy now that
// node-detectors-v14 has moved that cross-check again.
const HISTORICAL_NODE_V13_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v13",
    "digest": "ee3fa1c032693bfc9203e2a1e6801d6c1687e3dd7c077f6c370b6630de525523"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@6",
    "keystroke-exfiltration": "synthetic-sentinel@5",
    "cname-uncloaking": "dns-cname-chain@5",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@9"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v2",
    "digest": "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v14 producer fields, frozen when node-detectors-v15
// closed the v19 rows: v13's fields with the registry and the privacy-policy
// cross-check that v14 moved.
const HISTORICAL_NODE_V14_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v14",
    "digest": "f38208f66f7073b73f933c9c6315955e56332d3aa1eea3ef79b73268b9df35b6"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@6",
    "keystroke-exfiltration": "synthetic-sentinel@5",
    "cname-uncloaking": "dns-cname-chain@5",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@10"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v2",
    "digest": "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v15 producer fields, frozen when node-detectors-v16
// closed the v20 rows: v14's fields with the registry and the fingerprint
// observer that v15 moved.
const HISTORICAL_NODE_V15_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v15",
    "digest": "940c0c9e40976a953c24ee0919311d41901d531909ddad9ff3b7c25b294759e0"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@7",
    "keystroke-exfiltration": "synthetic-sentinel@5",
    "cname-uncloaking": "dns-cname-chain@5",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@10"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v2",
    "digest": "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v16 producer fields, frozen when node-detectors-v17
// closed the v21 rows: v15's fields with the registry and the fingerprint
// observer that v16 moved.
const HISTORICAL_NODE_V16_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v16",
    "digest": "fe7a02dd604ca07e3ac14ae34ee64605175325e367599930ffd1ce8dae68c129"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@8",
    "keystroke-exfiltration": "synthetic-sentinel@5",
    "cname-uncloaking": "dns-cname-chain@5",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@10"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v2",
    "digest": "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v17 producer fields, frozen when the October 18 list
// adoption closed the v22 list row: v16's fields with the registry and the
// fingerprint observer that v17 moved. node-detectors-v18 closed the other
// two v22 rows, the October 18 list row and the no-list row, to these same
// fields.
const HISTORICAL_NODE_V17_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v17",
    "digest": "40b13770367bbb9e3e74c389110d5bca75a57fa803e46cb09b5a3ec69259b9f8"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@9",
    "keystroke-exfiltration": "synthetic-sentinel@5",
    "cname-uncloaking": "dns-cname-chain@5",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@10"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v2",
    "digest": "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v18 producer fields, frozen when the October 19 list
// adoption closed the v23 list row: v17's fields with the registry and the
// privacy-policy cross-check that v18 moved. node-detectors-v19 closed the
// other two v23 rows, the October 19 list row and the no-list row, to these
// same fields.
const HISTORICAL_NODE_V18_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v18",
    "digest": "5d13b8acc52693d727fe9c180d79301fc77fcd6b842eee5a1a749d6f40c0b95e"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@9",
    "keystroke-exfiltration": "synthetic-sentinel@5",
    "cname-uncloaking": "dns-cname-chain@5",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@11"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v2",
    "digest": "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v19 producer fields, frozen when node-detectors-v20
// closed the two v24 rows, the October 19 list row and the no-list row: v18's
// fields with the registry, the input probe, the CNAME probe and the
// privacy-policy cross-check that v19 moved.
const HISTORICAL_NODE_V19_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v19",
    "digest": "c6d2528492151bc745e3e6a6248379e979383df6f952f92a95c3e1cdfb52942d"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@9",
    "keystroke-exfiltration": "synthetic-sentinel@6",
    "cname-uncloaking": "dns-cname-chain@6",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@12"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v2",
    "digest": "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v20 producer fields, frozen when node-detectors-v21
// closed the two v25 rows, the October 19 list row and the no-list row: v19's
// fields with the registry and the privacy-policy cross-check that v20 moved.
const HISTORICAL_NODE_V20_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v20",
    "digest": "30f7aa038ba10a9a0d94404a59023d47e3e0eac6dd358d66300ce7158a9ae75a"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@9",
    "keystroke-exfiltration": "synthetic-sentinel@6",
    "cname-uncloaking": "dns-cname-chain@6",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@13"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v2",
    "digest": "502d149030a4b771031a41ec71760e02d801a569ef0fe9725b01036351b10f2b"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v21 producer fields, frozen when node-detectors-v22
// closed the two v26 rows, the October 19 list row and the no-list row: v20's
// fields with the registry, the fingerprint observer and the obligations that
// v21 moved.
const HISTORICAL_NODE_V21_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v21",
    "digest": "8e5f425873260a8587984c38758831ed400128c9e3c89f4a0f144fdfd4b0a5f9"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@10",
    "keystroke-exfiltration": "synthetic-sentinel@6",
    "cname-uncloaking": "dns-cname-chain@6",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@3",
    "privacy-policy": "policy-text-cross-check@13"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v3",
    "digest": "f023d19e5cce23873ecd61af6d5f957002db137c8d81883f11965ab1afa518b2"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v22 producer fields, frozen when node-detectors-v23
// closed the two v27 rows, the October 19 list row and the no-list row: v21's
// fields with the registry, the fingerprint observer and the consent probe
// that v22 moved.
const HISTORICAL_NODE_V22_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v22",
    "digest": "e4367c5d88e33ccfa54b14e261c506202edecc05d74e38fa606a3a49364eff68"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@11",
    "keystroke-exfiltration": "synthetic-sentinel@6",
    "cname-uncloaking": "dns-cname-chain@6",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@4",
    "privacy-policy": "policy-text-cross-check@13"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v3",
    "digest": "f023d19e5cce23873ecd61af6d5f957002db137c8d81883f11965ab1afa518b2"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v23 producer fields, frozen when the 2026-11 toolchain
// epoch closed the two v28 rows, the October 19 list row and the no-list row.
// No detector moved in that epoch, so the two v29 rows ran these fields too,
// and node-detectors-v24 closed them to the same literals.
const HISTORICAL_NODE_V23_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v23",
    "digest": "643765c7f4cc7d017f023161d671d886b521e9ed5ad37c9fc761fd33882b093d"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@12",
    "keystroke-exfiltration": "synthetic-sentinel@6",
    "cname-uncloaking": "dns-cname-chain@6",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@5",
    "privacy-policy": "policy-text-cross-check@13"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v3",
    "digest": "f023d19e5cce23873ecd61af6d5f957002db137c8d81883f11965ab1afa518b2"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v24 producer fields, frozen when the 2026-12 toolchain
// epoch closed the two v30 rows, the October 19 list row and the no-list row.
// No detector moved in that epoch, so the two v31 rows ran these fields too,
// and node-detectors-v25 closed them to the same literals.
const HISTORICAL_NODE_V24_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v24",
    "digest": "24ac48817c142a88a9498c1de5b6104381c888c5d3a2b78f369672a03fe9ef1c"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@13",
    "keystroke-exfiltration": "synthetic-sentinel@6",
    "cname-uncloaking": "dns-cname-chain@6",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@5",
    "privacy-policy": "policy-text-cross-check@13"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v3",
    "digest": "f023d19e5cce23873ecd61af6d5f957002db137c8d81883f11965ab1afa518b2"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v25 producer fields (fingerprint-observer@14), frozen
// when node-detectors-v26 closed the two v32 rows, the October 19 list row and
// the no-list row. Only the registry and the fingerprint observer differ from
// the v24 fields.
const HISTORICAL_NODE_V25_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v25",
    "digest": "601ebe3084f8066c5ebe90c090bc7254fb81f32f2d979aaf574e009805105a36"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@14",
    "keystroke-exfiltration": "synthetic-sentinel@6",
    "cname-uncloaking": "dns-cname-chain@6",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@5",
    "privacy-policy": "policy-text-cross-check@13"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v3",
    "digest": "f023d19e5cce23873ecd61af6d5f957002db137c8d81883f11965ab1afa518b2"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v26 producer fields (fingerprint-observer@15), frozen
// when the November 16 list adoption closed the v33 list row: v25's fields
// with the registry and the fingerprint observer that v26 moved.
// node-detectors-v27 closed the other two v33 rows, the November 16 list row
// and the no-list row, to these fields as well.
const HISTORICAL_NODE_V26_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v26",
    "digest": "43a70dc072ba80e54029b52bea3bfed49c232d9ae9b753c5d6649eee833c97c1"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@15",
    "keystroke-exfiltration": "synthetic-sentinel@6",
    "cname-uncloaking": "dns-cname-chain@6",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@5",
    "privacy-policy": "policy-text-cross-check@13"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v3",
    "digest": "f023d19e5cce23873ecd61af6d5f957002db137c8d81883f11965ab1afa518b2"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Exact node-detectors-v27 producer fields (policy-text-cross-check@14),
// frozen when the 2027-01 toolchain epoch closed the two v34 rows, taken from
// the tables at 6d9ec912 by executing them. The v35 rows kept these fields
// until the 2027-02 epoch moved the policy detector to @15.
const HISTORICAL_NODE_V27_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: Object.freeze({
    "version": "node-detectors-v27",
    "digest": "2ac1c5c3eefb8acdbb28e13f1142b39d6f2518011c9f72cdde081859aa5d44e0"
  } as const),
  detectorVersions: Object.freeze({
    "fingerprint-heuristics": "fingerprint-observer@15",
    "keystroke-exfiltration": "synthetic-sentinel@6",
    "cname-uncloaking": "dns-cname-chain@6",
    "pixel-events": "pixel-request-decoder@6",
    "consent-banner": "consent-control-and-state@5",
    "privacy-policy": "policy-text-cross-check@14"
  } as const),
  detectorStatusContractVersion: "detector-status-v2",
  detectorObligations: Object.freeze({
    "version": "detector-obligations-v3",
    "digest": "f023d19e5cce23873ecd61af6d5f957002db137c8d81883f11965ab1afa518b2"
  } as const),
  serviceRoleTaxonomy: Object.freeze({
    "version": "service-role-taxonomy-v1",
    "digest": "dfccf71d4119c154e71bf7908dd2914557e8fc981951941594b16b00b712ed67"
  } as const),
  trackerCatalog: Object.freeze({
    "source": "Hand-curated service catalog",
    "version": "hand-curated-2026.08",
    "entries": 146,
    "digest": "e94970de235fc80254de8ed99b94316a252e52aa1c2e748c8fbfc3c093b908f4"
  } as const),
  publicLimits: Object.freeze({
    "phases": 16,
    "warnings": 64,
    "requests": 1000,
    "cookieRecords": 1000,
    "cookieMutations": 2000,
    "storageRecords": 1000,
    "storageMutations": 2000,
    "fingerprintEvents": 1000,
    "fingerprintDetections": 256,
    "cnameCloaks": 256,
    "pixelEvents": 512,
    "consentObservations": 32,
    "policyClaims": 32,
    "policyEntities": 100
  } as const),
  phaseOmissionContractVersion: "phase-omission-v2",
});

// Freeze the producer that used the December 12 lists before this refresh.
// Only the registry and privacy policy detector changed from v27.
const HISTORICAL_NODE_V28_FIELDS: NodeTupleFields = Object.freeze({
  ...HISTORICAL_NODE_V27_FIELDS,
  detectorRegistry: Object.freeze({
    version: "node-detectors-v28",
    digest: "67e4acc9b9b0d7959ee2307ae9a2e031124f37c812ae35912da62ece4fe7f0a4"
  }),
  detectorVersions: Object.freeze({
    ...HISTORICAL_NODE_V27_FIELDS.detectorVersions,
    "privacy-policy": "policy-text-cross-check@15"
  })
});
const HISTORICAL_NODE_V29_FIELDS: NodeTupleFields = Object.freeze({
  ...HISTORICAL_NODE_V28_FIELDS,
  detectorRegistry: Object.freeze({
    version: "node-detectors-v29",
    digest: "7b25b603420d82b9baccfda5471a0421449c7cff5b1d02642931575d1bc86a6e"
  }),
  detectorVersions: Object.freeze({
    ...HISTORICAL_NODE_V28_FIELDS.detectorVersions,
    "privacy-policy": "policy-text-cross-check@16"
  })
});

// Retain the exact pre-refresh producer. Future live detector or catalog
// revisions must not widen what these downloaded files can claim.
const HISTORICAL_NODE_V30_FIELDS: NodeTupleFields = Object.freeze({
  ...HISTORICAL_NODE_V29_FIELDS,
  detectorRegistry: Object.freeze({
    version: "node-detectors-v30",
    digest: "7b8f68e79601f52cb80dccb301ea54e262c9754c14d305e9f250ebd234622bd3"
  }),
  detectorVersions: Object.freeze({
    ...HISTORICAL_NODE_V29_FIELDS.detectorVersions,
    "fingerprint-heuristics": "fingerprint-observer@16",
    "keystroke-exfiltration": "synthetic-sentinel@7",
    "pixel-events": "pixel-request-decoder@7",
    "consent-banner": "consent-control-and-state@6",
    "privacy-policy": "policy-text-cross-check@17"
  }),
  trackerCatalog: Object.freeze({
    source: "Hand-curated service catalog",
    version: "hand-curated-2026.12",
    entries: 145,
    digest: "2e0cca30e5b700ff21262eb71b913ac66da74a8415e93f4357eca133a434308e"
  })
});

const ACTIVE_DETECTOR_STATUS_CONTRACT_VERSION: DetectorStatusContractVersion =
  isDetectorReasonCode("evidence-cap-reached") ? "detector-status-v2" : "detector-status-v1";
const ACTIVE_NODE_FIELDS: NodeTupleFields = Object.freeze({
  detectorRegistry: ACTIVE_REGISTRY,
  detectorVersions: ACTIVE_DETECTOR_VERSIONS,
  detectorStatusContractVersion: ACTIVE_DETECTOR_STATUS_CONTRACT_VERSION,
  detectorObligations: ACTIVE_DETECTOR_OBLIGATIONS,
  serviceRoleTaxonomy: ACTIVE_SERVICE_ROLE_TAXONOMY,
  trackerCatalog: ACTIVE_TRACKER_CATALOG,
  publicLimits: NODE_R2_PUBLIC_LIMITS,
  phaseOmissionContractVersion: PHASE_OMISSION_CONTRACT_VERSION
});

function nodeTuple(
  id: string,
  normalizationVersion: string,
  methodologyVersion: string,
  fields: NodeTupleFields,
  adblockIdentity: AdblockIdentity
): NodeR2ProducerTuple {
  return Object.freeze({
    id,
    normalizationVersion,
    methodologyVersion,
    detectorRegistry: fields.detectorRegistry,
    detectorVersions: fields.detectorVersions,
    detectorStatusContractVersion: fields.detectorStatusContractVersion,
    detectorObligations: fields.detectorObligations,
    serviceRoleTaxonomy: fields.serviceRoleTaxonomy,
    trackerCatalog: fields.trackerCatalog,
    adblockIdentity,
    publicLimits: fields.publicLimits,
    phaseOmissionContractVersion: fields.phaseOmissionContractVersion,
    runtimeIdentity: NODE_RUNTIME_IDENTITY
  });
}

// A list refresh does not mint a second no-list producer, so that row stays
// live and keeps its place ahead of the new list row.
const ACTIVE_NODE_TUPLES: readonly NodeR2ProducerTuple[] = Object.freeze([
  nodeTuple("node-v40-active-no-adblock",
    NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION, NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION,
    ACTIVE_NODE_FIELDS, null
  ),
  nodeTuple("node-v40-active-lists-2026-12-28",
    NODE_SCAN_REPORT_V2_R2_NORMALIZATION_VERSION, NODE_SCAN_REPORT_V2_R2_METHODOLOGY_VERSION,
    ACTIVE_NODE_FIELDS, NODE_R2_CURRENT_ADBLOCK_IDENTITY
  )
]);

/**
 * Exact, immutable wire producer rows. Every entry names one complete accepted
 * combination. There is no independent "allowed methodologies" set or
 * adblock-engine check that can accidentally cross-product two releases.
 */
export const NODE_R2_PRODUCER_TUPLES: readonly NodeR2ProducerTuple[] = Object.freeze([
  nodeTuple(
    "node-v3-shadow-lists-2026-07-12",
    NODE_V3_NORMALIZATION,
    HISTORICAL_NODE_R2_V3_METHODOLOGY_VERSION,
    NODE_V3_FIELDS,
    HISTORICAL_NODE_R2_V3_SHADOW_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v3-lists-2026-07-13",
    NODE_V3_NORMALIZATION,
    HISTORICAL_NODE_R2_V3_METHODOLOGY_VERSION,
    NODE_V3_FIELDS,
    HISTORICAL_NODE_R2_V3_ADBLOCK_IDENTITY
  ),
  nodeTuple("node-v3-no-adblock", NODE_V3_NORMALIZATION, HISTORICAL_NODE_R2_V3_METHODOLOGY_VERSION, NODE_V3_FIELDS, null),
  nodeTuple(
    "node-v3-migrated-shadow-lists-2026-07-12",
    NODE_V3_MIGRATED_NORMALIZATION,
    HISTORICAL_NODE_R2_V3_METHODOLOGY_VERSION,
    NODE_V3_FIELDS,
    HISTORICAL_NODE_R2_V3_SHADOW_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v3-migrated-lists-2026-07-13",
    NODE_V3_MIGRATED_NORMALIZATION,
    HISTORICAL_NODE_R2_V3_METHODOLOGY_VERSION,
    NODE_V3_FIELDS,
    HISTORICAL_NODE_R2_V3_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v3-migrated-no-adblock",
    NODE_V3_MIGRATED_NORMALIZATION,
    HISTORICAL_NODE_R2_V3_METHODOLOGY_VERSION,
    NODE_V3_FIELDS,
    null
  ),
  nodeTuple(
    "node-v4-dbb6-lists-2026-07-13",
    NODE_DBB6_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    HISTORICAL_NODE_R2_V4_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-dbb6-lists-2026-07-25",
    NODE_DBB6_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-dbb6-no-adblock",
    NODE_DBB6_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    null
  ),
  nodeTuple(
    "node-v4-6e87-lists-2026-07-25",
    NODE_6E87_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-6e87-no-adblock",
    NODE_6E87_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    null
  ),
  nodeTuple(
    "node-v4-5b1f-lists-2026-07-25",
    NODE_5B1F_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-5b1f-no-adblock",
    NODE_5B1F_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    null
  ),
  nodeTuple(
    "node-v4-6131-pw161-lists-2026-07-25",
    NODE_6131_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-6131-pw161-no-adblock",
    NODE_6131_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    null
  ),
  nodeTuple(
    "node-v4-68c3-pw161-lists-2026-07-25",
    NODE_68C3_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-68c3-pw161-no-adblock",
    NODE_68C3_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    null
  ),
  nodeTuple(
    "node-v4-68c3-pw162-lists-2026-07-25",
    NODE_68C3_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_PLAYWRIGHT_1_62_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-68c3-pw162-no-adblock",
    NODE_68C3_NORMALIZATION,
    HISTORICAL_NODE_R2_V4_PLAYWRIGHT_1_62_METHODOLOGY_VERSION,
    NODE_V4_FIELDS,
    null
  ),
  // Pinned to the b68c literal, not the computed active constant: these rows
  // describe a closed epoch, and the active identity moved on when
  // catalog-review-v3 changed the policy digest.
  nodeTuple(
    "node-v4-b68c-pre-accountability-lists-2026-07-25",
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_NORMALIZATION_VERSION,
    PRE_ACCOUNTABILITY_NODE_R2_METHODOLOGY_VERSION,
    PRE_ACCOUNTABILITY_FIELDS,
    HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-b68c-pre-accountability-no-adblock",
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_NORMALIZATION_VERSION,
    PRE_ACCOUNTABILITY_NODE_R2_METHODOLOGY_VERSION,
    PRE_ACCOUNTABILITY_FIELDS,
    null
  ),
  nodeTuple(
    "node-v4-b68c-accountability-v1-lists-2026-07-25",
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_NORMALIZATION_VERSION,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_ACCOUNTABILITY_V1_FIELDS,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-b68c-accountability-v1-no-adblock",
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_NORMALIZATION_VERSION,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_ACCOUNTABILITY_V1_FIELDS,
    null
  ),
  // ServiceRole shipped at 8465f3d9134ab6c443256b90a4ead97e91904d4b
  // before the catalog/normalizer moved at 6c94b0d1ecfd14071380a51bd16d555b0967df0f.
  ...[HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY, null].map((adblock) => nodeTuple(
    `node-v4-b68c-service-role-v1-${adblock ? "lists-2026-07-25" : "no-adblock"}`,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_NORMALIZATION_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_NODE_R2_METHODOLOGY_VERSION,
    Object.freeze({ ...HISTORICAL_SERVICE_ROLE_V1_FIELDS,
      trackerCatalog: HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_TRACKER_CATALOG }),
    adblock
  )),
  nodeTuple(
    "node-v4-ec26-lists-2026-07-25",
    NODE_EC26_NORMALIZATION,
    HISTORICAL_SERVICE_ROLE_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-ec26-no-adblock",
    NODE_EC26_NORMALIZATION,
    HISTORICAL_SERVICE_ROLE_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    null
  ),
  // The 6c78 identity as it stood under tldts@7.4.9: the sanitizer's admitted
  // vocabulary is unchanged in the active identity, only the public-suffix
  // engine moved, so these rows differ from the active ones in the tldts
  // component and in the Playwright version of their methodology.
  nodeTuple(
    "node-v4-6c78-tldts749-lists-2026-07-25",
    NODE_6C78_TLDTS_749_NORMALIZATION,
    HISTORICAL_SERVICE_ROLE_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    HISTORICAL_R2_LISTS_2026_07_25_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-6c78-tldts749-no-adblock",
    NODE_6C78_TLDTS_749_NORMALIZATION,
    HISTORICAL_SERVICE_ROLE_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    null
  ),
  nodeTuple(
    "node-v4-6c78-tldts7410-lists-2026-08-04",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_NODE_R2_2026_08_04_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    HISTORICAL_R2_LISTS_2026_08_04_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-6c78-tldts7410-lists-2026-08-11",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    HISTORICAL_R2_LISTS_2026_08_11_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-6c78-tldts7410-lists-2026-08-14",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    HISTORICAL_R2_LISTS_2026_08_14_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-6c78-tldts7410-lists-2026-08-14-evening",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    HISTORICAL_R2_LISTS_2026_08_14_EVENING_ADBLOCK_IDENTITY
  ),
  // The August 15 lists shipped at 63a51f00d8c5262274fe44ab0929d32528e87827
  // before resource-budget-v2. Preserve both epochs and the no-list variant.
  ...[HISTORICAL_R2_LISTS_2026_08_15_ADBLOCK_IDENTITY, null].map(adblock => nodeTuple(
    `node-v4-resource-budget-v1-${adblock ? "lists-2026-08-15" : "no-adblock"}`,
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_RESOURCE_BUDGET_V1_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS, adblock
  )),
  nodeTuple(
    "node-v4-6c78-tldts7410-lists-2026-08-15",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_DETECTOR_V4_RESOURCE_BUDGET_V2_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    HISTORICAL_R2_LISTS_2026_08_15_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v4-6c78-tldts7410-no-adblock",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_DETECTOR_V4_RESOURCE_BUDGET_V2_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_SERVICE_ROLE_V1_FIELDS,
    null
  ),
  // Closed: node-detectors-v5 was the deployed producer for a single day
  // (2026-08-16 to 2026-08-17) before fingerprint-observer@3 revised stack
  // attribution. The committed corpus holds no v5 report, but live scans could
  // publish under it during that window, so its rows stay replayable rather
  // than orphaning whatever that day produced.
  nodeTuple(
    "node-v5-6c78-tldts7410-lists-2026-08-15",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_DETECTOR_V5_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_DETECTOR_V5_FIELDS,
    HISTORICAL_R2_LISTS_2026_08_15_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v5-6c78-tldts7410-no-adblock",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_DETECTOR_V5_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_DETECTOR_V5_FIELDS,
    null
  ),
  // Closed: node-detectors-v6 under the original GPC worker mechanism was the
  // deployed producer from 2026-08-17 until gpc-worker-application-v2. The
  // committed corpus holds no v6 report, but live scans could publish during
  // that window, so the rows stay replayable; only the methodology component
  // separates them from the active pair.
  nodeTuple(
    "node-v6-6c78-tldts7410-lists-2026-08-15",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_DETECTOR_V6_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_DETECTOR_V6_FIELDS,
    HISTORICAL_R2_LISTS_2026_08_15_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v6-6c78-tldts7410-no-adblock",
    HISTORICAL_NODE_R2_2026_08_04_NORMALIZATION_VERSION,
    HISTORICAL_DETECTOR_V6_NODE_R2_METHODOLOGY_VERSION,
    HISTORICAL_DETECTOR_V6_FIELDS,
    null
  ),
  nodeTuple("node-v6-gpc-worker-v2-6c78-tldts7410-lists-2026-08-15", HISTORICAL_GPC_V2_NODE_NORMALIZATION, HISTORICAL_GPC_V2_NODE_METHODOLOGY, HISTORICAL_DETECTOR_V6_FIELDS, HISTORICAL_GPC_V2_ADBLOCK),
  nodeTuple("node-v6-gpc-worker-v2-6c78-tldts7410-no-adblock", HISTORICAL_GPC_V2_NODE_NORMALIZATION, HISTORICAL_GPC_V2_NODE_METHODOLOGY, HISTORICAL_DETECTOR_V6_FIELDS, null),
  nodeTuple(
    "node-v7-active-probe-v2-active-lists-2026-08-15", HISTORICAL_NODE_V7_NORMALIZATION,
    HISTORICAL_NODE_V7_METHODOLOGY, HISTORICAL_NODE_V7_FIELDS,
    HISTORICAL_R2_LISTS_2026_08_15_ADBLOCK_IDENTITY
  ),
  nodeTuple(
    "node-v7-active-probe-v2-active-no-adblock", HISTORICAL_NODE_V7_NORMALIZATION,
    HISTORICAL_NODE_V7_METHODOLOGY, HISTORICAL_NODE_V7_FIELDS, null
  ),
  nodeTuple("node-v8-pixel-coverage-active-lists-2026-08-15", HISTORICAL_NODE_V7_NORMALIZATION,
    HISTORICAL_NODE_V7_METHODOLOGY, HISTORICAL_NODE_V8_FIELDS,
    HISTORICAL_R2_LISTS_2026_08_15_ADBLOCK_IDENTITY
  ),
  nodeTuple("node-v8-pixel-coverage-active-no-adblock", HISTORICAL_NODE_V7_NORMALIZATION,
    HISTORICAL_NODE_V7_METHODOLOGY, HISTORICAL_NODE_V8_FIELDS,
    null
  ),
  // Local acceptance reports from the catalog fix retain their exact producer.
  nodeTuple("node-v9-catalog-suffix-active-lists-2026-08-15",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:42735187d5a7121bacd36074418a138c64dfb0eb5575b5983a134398670e5384+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1",
    HISTORICAL_NODE_V7_METHODOLOGY, HISTORICAL_NODE_V8_FIELDS, HISTORICAL_R2_LISTS_2026_08_15_ADBLOCK_IDENTITY
  ),
  nodeTuple("node-v9-catalog-suffix-active-no-adblock",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:42735187d5a7121bacd36074418a138c64dfb0eb5575b5983a134398670e5384+tldts@7.4.10+node-evidence-policy-v1+r2-http-status-compat-v1",
    HISTORICAL_NODE_V7_METHODOLOGY, HISTORICAL_NODE_V8_FIELDS, null
  ),
  // The outgoing list and no-list modes remain closed to their exact source
  // identity. A list-only refresh does not mint a second no-list producer.
  nodeTuple("node-v10-network-security-active-lists-2026-08-15",
    HISTORICAL_NODE_V10_NORMALIZATION, HISTORICAL_NODE_V10_METHODOLOGY,
    HISTORICAL_NODE_V8_FIELDS, HISTORICAL_R2_LISTS_2026_08_15_ADBLOCK_IDENTITY
  ),
  nodeTuple("node-v10-network-security-active-no-adblock",
    HISTORICAL_NODE_V10_NORMALIZATION, HISTORICAL_NODE_V10_METHODOLOGY,
    HISTORICAL_NODE_V8_FIELDS, null
  ),
  // The node-detectors-v8 production producer after the September filter
  // adoption, closed to its exact source identity by node-detectors-v9. Its
  // no-list mode is the row above, which the adoption did not re-mint.
  nodeTuple("node-v10-network-security-active-lists-2026-09-07",
    HISTORICAL_NODE_V10_NORMALIZATION, HISTORICAL_NODE_V10_METHODOLOGY,
    HISTORICAL_NODE_V8_FIELDS, HISTORICAL_R2_LISTS_2026_09_07_ADBLOCK_IDENTITY
  ),
  // The node-detectors-v9 production producer, with and without the September
  // 21 lists, closed to its exact source identity by the 2026-09 toolchain
  // epoch: Playwright 1.62.1, adblock-rust 0.13.2 and tldts 7.4.10.
  nodeTuple("node-v11-detectors-v9-active-lists-2026-09-21",
    HISTORICAL_NODE_V11_NORMALIZATION, HISTORICAL_NODE_V10_METHODOLOGY,
    HISTORICAL_NODE_V9_FIELDS, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_IDENTITY
  ),
  nodeTuple("node-v11-detectors-v9-active-no-adblock",
    HISTORICAL_NODE_V11_NORMALIZATION, HISTORICAL_NODE_V10_METHODOLOGY,
    HISTORICAL_NODE_V9_FIELDS, null
  ),
  // The 2026-09 toolchain epoch's production producer, with and without the
  // September 21 lists, closed to its exact source identity by the
  // node-detectors-v10 measurement epoch: the v12 methodology, the cb7064
  // policy digest under tldts 7.4.13, node-detectors-v9 and adblock-rust 0.13.3.
  nodeTuple("node-v12-toolchain-2026-09-active-lists-2026-09-21",
    HISTORICAL_NODE_V12_NORMALIZATION, HISTORICAL_NODE_V12_METHODOLOGY,
    HISTORICAL_NODE_V9_FIELDS, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v12-toolchain-2026-09-active-no-adblock",
    HISTORICAL_NODE_V12_NORMALIZATION, HISTORICAL_NODE_V12_METHODOLOGY,
    HISTORICAL_NODE_V9_FIELDS, null
  ),
  // The node-detectors-v10 measurement epoch's producer, with and without the
  // September 21 lists, closed to its exact source identity by
  // public-string-policy-v4: the v13 methodology, the b40a333a policy digest
  // under tldts 7.4.13, node-detectors-v10 and adblock-rust 0.13.3.
  nodeTuple("node-v13-detectors-v10-active-lists-2026-09-21",
    HISTORICAL_NODE_V13_NORMALIZATION, HISTORICAL_NODE_V13_METHODOLOGY,
    HISTORICAL_NODE_V10_FIELDS, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v13-detectors-v10-active-no-adblock",
    HISTORICAL_NODE_V13_NORMALIZATION, HISTORICAL_NODE_V13_METHODOLOGY,
    HISTORICAL_NODE_V10_FIELDS, null
  ),
  // The public-string-policy-v4 producer (89ae341f), with and without the
  // September 21 lists, closed to its exact source identity by
  // node-detectors-v11: the v13 methodology, the 359b216f policy digest under
  // tldts 7.4.13, node-detectors-v10 and adblock-rust 0.13.3.
  nodeTuple("node-v14-public-string-policy-v4-active-lists-2026-09-21",
    HISTORICAL_NODE_V14_NORMALIZATION, HISTORICAL_NODE_V13_METHODOLOGY,
    HISTORICAL_NODE_V10_FIELDS, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v14-public-string-policy-v4-active-no-adblock",
    HISTORICAL_NODE_V14_NORMALIZATION, HISTORICAL_NODE_V13_METHODOLOGY,
    HISTORICAL_NODE_V10_FIELDS, null
  ),
  // The node-detectors-v11 production producer with the September 21 lists,
  // closed to its exact source identity by the September 28 list adoption: the
  // v15 methodology, the 63947670 policy digest under tldts 7.4.13,
  // node-detectors-v11 and adblock-rust 0.13.3. Its no-list mode is the
  // v15 no-list row below, which a list-only adoption does not re-mint.
  nodeTuple("node-v15-detectors-v11-active-lists-2026-09-21",
    HISTORICAL_NODE_V15_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V11_FIELDS, HISTORICAL_R2_LISTS_2026_09_21_ADBLOCK_0_13_3_IDENTITY
  ),
  // The node-detectors-v11 production producer, with and without the
  // September 28 lists, closed to its exact source identity by
  // node-detectors-v12: the v15 methodology, the 63947670 policy digest under
  // tldts 7.4.13, node-detectors-v11 and adblock-rust 0.13.3.
  nodeTuple("node-v15-detectors-v11-active-lists-2026-09-28",
    HISTORICAL_NODE_V15_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V11_FIELDS, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v15-detectors-v11-active-no-adblock",
    HISTORICAL_NODE_V15_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V11_FIELDS, null
  ),
  // The node-detectors-v12 production producer, with and without the
  // September 28 lists, closed to its exact source identity by the 2026-10
  // toolchain epoch: the v15 methodology, the 344fdfdf policy digest under
  // tldts 7.4.13, node-detectors-v12 and adblock-rust 0.13.3.
  nodeTuple("node-v16-detectors-v12-active-lists-2026-09-28",
    HISTORICAL_NODE_V16_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V12_FIELDS, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v16-detectors-v12-active-no-adblock",
    HISTORICAL_NODE_V16_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V12_FIELDS, null
  ),
  // The 2026-10 toolchain production producer, with and without the
  // September 28 lists, closed to its exact source identity by
  // node-detectors-v13: the v15 methodology, the 344fdfdf policy digest under
  // tldts 7.4.16, node-detectors-v12 and adblock-rust 0.13.3.
  nodeTuple("node-v17-toolchain-2026-10-active-lists-2026-09-28",
    HISTORICAL_NODE_V17_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V12_FIELDS, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v17-toolchain-2026-10-active-no-adblock",
    HISTORICAL_NODE_V17_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V12_FIELDS, null
  ),
  // The node-detectors-v13 producer, with and without the September 28 lists,
  // closed to its exact source identity by node-detectors-v14: the v15
  // methodology, the 344fdfdf policy digest under tldts 7.4.16,
  // node-detectors-v13 and adblock-rust 0.13.3.
  nodeTuple("node-v18-detectors-v13-active-lists-2026-09-28",
    HISTORICAL_NODE_V17_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V13_FIELDS, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v18-detectors-v13-active-no-adblock",
    HISTORICAL_NODE_V17_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V13_FIELDS, null
  ),
  // The node-detectors-v14 producer, with and without the September 28
  // lists, closed to its exact source identity by node-detectors-v15: the v15
  // methodology, the 344fdfdf policy digest under tldts 7.4.16,
  // node-detectors-v14 and adblock-rust 0.13.3.
  nodeTuple("node-v19-detectors-v14-active-lists-2026-09-28",
    HISTORICAL_NODE_V17_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V14_FIELDS, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v19-detectors-v14-active-no-adblock",
    HISTORICAL_NODE_V17_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V14_FIELDS, null
  ),
  // The node-detectors-v15 producer, with and without the September 28
  // lists, closed to its exact source identity by node-detectors-v16: the v15
  // methodology, the bc719d41 policy digest under tldts 7.4.16,
  // node-detectors-v15 and adblock-rust 0.13.3.
  nodeTuple("node-v20-detectors-v15-active-lists-2026-09-28",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V15_FIELDS, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v20-detectors-v15-active-no-adblock",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V15_FIELDS, null
  ),
  // The node-detectors-v16 producer, with and without the September 28
  // lists, closed to its exact source identity by node-detectors-v17: the v15
  // methodology, the bc719d41 policy digest under tldts 7.4.16,
  // node-detectors-v16 and adblock-rust 0.13.3.
  nodeTuple("node-v21-detectors-v16-active-lists-2026-09-28",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V16_FIELDS, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v21-detectors-v16-active-no-adblock",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V16_FIELDS, null
  ),
  // The node-detectors-v17 list row with the September 28 lists, closed to its
  // exact source identity by the October 18 list adoption: the v15
  // methodology, the bc719d41 policy digest under tldts 7.4.16,
  // node-detectors-v17 and adblock-rust 0.13.3. Only the list snapshot moved.
  nodeTuple("node-v22-detectors-v17-active-lists-2026-09-28",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V17_FIELDS, HISTORICAL_R2_LISTS_2026_09_28_ADBLOCK_0_13_3_IDENTITY
  ),
  // The node-detectors-v17 producer, with the October 18 lists and without
  // lists, closed to its exact source identity by node-detectors-v18: the v15
  // methodology, the bc719d41 policy digest under tldts 7.4.16,
  // node-detectors-v17 and adblock-rust 0.13.3.
  nodeTuple("node-v22-detectors-v17-active-lists-2026-10-18",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V17_FIELDS, HISTORICAL_R2_LISTS_2026_10_18_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v22-detectors-v17-active-no-adblock",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V17_FIELDS, null
  ),
  // The node-detectors-v18 list row with the October 18 lists, closed to its
  // exact source identity by the October 19 list adoption: the v15
  // methodology, the bc719d41 policy digest under tldts 7.4.16,
  // node-detectors-v18 and adblock-rust 0.13.3.
  nodeTuple("node-v23-detectors-v18-active-lists-2026-10-18",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V18_FIELDS, HISTORICAL_R2_LISTS_2026_10_18_ADBLOCK_0_13_3_IDENTITY
  ),
  // The node-detectors-v18 producer, with the October 19 lists and without
  // lists, closed to its exact source identity by node-detectors-v19: the v15
  // methodology, the bc719d41 policy digest under tldts 7.4.16,
  // node-detectors-v18 and adblock-rust 0.13.3.
  nodeTuple("node-v23-detectors-v18-active-lists-2026-10-19",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V18_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v23-detectors-v18-active-no-adblock",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V18_FIELDS, null
  ),
  // The node-detectors-v19 producer, with the October 19 lists and without
  // lists, closed to its exact source identity by node-detectors-v20: the v15
  // methodology, the bc719d41 policy digest under tldts 7.4.16,
  // node-detectors-v19 and adblock-rust 0.13.3.
  nodeTuple("node-v24-detectors-v19-active-lists-2026-10-19",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V19_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v24-detectors-v19-active-no-adblock",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V19_FIELDS, null
  ),
  // The node-detectors-v20 producer, with the October 19 lists and without
  // lists, closed to its exact source identity by node-detectors-v21: the v15
  // methodology, the bc719d41 policy digest under tldts 7.4.16,
  // node-detectors-v20 and adblock-rust 0.13.3.
  nodeTuple("node-v25-detectors-v20-active-lists-2026-10-19",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V20_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v25-detectors-v20-active-no-adblock",
    HISTORICAL_NODE_V20_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V20_FIELDS, null
  ),
  // The node-detectors-v21 producer, with the October 19 lists and without
  // lists, closed to its exact source identity by node-detectors-v22: the v15
  // methodology, the 3a2328d7 policy digest under tldts 7.4.16,
  // node-detectors-v21 and adblock-rust 0.13.3.
  nodeTuple("node-v26-detectors-v21-active-lists-2026-10-19",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V21_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v26-detectors-v21-active-no-adblock",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V21_FIELDS, null
  ),
  // The node-detectors-v22 producer, with the October 19 lists and without
  // lists, closed to its exact source identity by node-detectors-v23: the v15
  // methodology, the 3a2328d7 policy digest under tldts 7.4.16,
  // node-detectors-v22 and adblock-rust 0.13.3.
  nodeTuple("node-v27-detectors-v22-active-lists-2026-10-19",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V22_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v27-detectors-v22-active-no-adblock",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V22_FIELDS, null
  ),
  // The node-detectors-v23 producer, with the October 19 lists and without
  // lists, closed to its exact source identity by the 2026-11 toolchain epoch:
  // the v15 methodology (Playwright 1.63.0), the 3a2328d7 policy digest under
  // tldts 7.4.16, node-detectors-v23 and adblock-rust 0.13.3.
  nodeTuple("node-v28-detectors-v23-active-lists-2026-10-19",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V23_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v28-detectors-v23-active-no-adblock",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V15_METHODOLOGY,
    HISTORICAL_NODE_V23_FIELDS, null
  ),
  // The 2026-11 toolchain producer, with the October 19 lists and without
  // lists, closed to its exact source identity by node-detectors-v24: the v29
  // methodology (Playwright 1.64.1), the 3a2328d7 policy digest under tldts
  // 7.4.16, node-detectors-v23 and adblock-rust 0.13.3.
  nodeTuple("node-v29-toolchain-2026-11-active-lists-2026-10-19",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V29_METHODOLOGY,
    HISTORICAL_NODE_V23_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v29-toolchain-2026-11-active-no-adblock",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V29_METHODOLOGY,
    HISTORICAL_NODE_V23_FIELDS, null
  ),
  // The node-detectors-v24 producer, with the October 19 lists and without
  // lists, closed to its exact source identity by the 2026-12 toolchain
  // epoch: the v29 methodology (Playwright 1.64.1, adblock-rust 0.13.3), which
  // it kept, the 3a2328d7 policy digest under tldts 7.4.16, node-detectors-v24
  // (fingerprint-observer@13) and, for the list row, adblock-rust 0.13.3.
  nodeTuple("node-v30-detectors-v24-active-lists-2026-10-19",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V29_METHODOLOGY,
    HISTORICAL_NODE_V24_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_3_IDENTITY
  ),
  nodeTuple("node-v30-detectors-v24-active-no-adblock",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V29_METHODOLOGY,
    HISTORICAL_NODE_V24_FIELDS, null
  ),
  // The 2026-12 toolchain producer, with the October 19 lists and without
  // lists, closed to its exact source identity by node-detectors-v25: the v31
  // methodology (adblock-rust 0.13.5, Playwright 1.65.0), the 3a2328d7 policy
  // digest under tldts 7.4.16, node-detectors-v24 (fingerprint-observer@13)
  // and, for the list row, adblock-rust 0.13.5.
  nodeTuple("node-v31-toolchain-2026-12-active-lists-2026-10-19",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V31_METHODOLOGY,
    HISTORICAL_NODE_V24_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY
  ),
  nodeTuple("node-v31-toolchain-2026-12-active-no-adblock",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V31_METHODOLOGY,
    HISTORICAL_NODE_V24_FIELDS, null
  ),
  // The node-detectors-v25 producer, with the October 19 lists and without
  // lists, closed to its exact source identity by node-detectors-v26: the v31
  // methodology (adblock-rust 0.13.5, Playwright 1.65.0), which it kept, the
  // 3a2328d7 policy digest under tldts 7.4.16, node-detectors-v25
  // (fingerprint-observer@14) and, for the list row, adblock-rust 0.13.5.
  nodeTuple("node-v32-detectors-v25-active-lists-2026-10-19",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V31_METHODOLOGY,
    HISTORICAL_NODE_V25_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY
  ),
  nodeTuple("node-v32-detectors-v25-active-no-adblock",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V31_METHODOLOGY,
    HISTORICAL_NODE_V25_FIELDS, null
  ),
  // The node-detectors-v26 list row with the October 19 lists, closed to its
  // exact source identity by the November 16 list adoption: the v31
  // methodology (adblock-rust 0.13.5, Playwright 1.65.0), the 3a2328d7 policy
  // digest under tldts 7.4.16, node-detectors-v26 (fingerprint-observer@15)
  // and adblock-rust 0.13.5. The v33 no-list row stayed live until
  // node-detectors-v27.
  nodeTuple("node-v33-detectors-v26-active-lists-2026-10-19",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V31_METHODOLOGY,
    HISTORICAL_NODE_V26_FIELDS, HISTORICAL_R2_LISTS_2026_10_19_ADBLOCK_0_13_5_IDENTITY
  ),
  // The node-detectors-v26 producer, with the November 16 lists and without
  // lists, closed to its exact source identity by node-detectors-v27: the v31
  // methodology (adblock-rust 0.13.5, Playwright 1.65.0), which it kept, the
  // 3a2328d7 policy digest under tldts 7.4.16, node-detectors-v26
  // (fingerprint-observer@15, policy-text-cross-check@13) and, for the list
  // row, the frozen November 16 lists under adblock-rust 0.13.5.
  nodeTuple("node-v33-detectors-v26-active-lists-2026-11-16",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V31_METHODOLOGY,
    HISTORICAL_NODE_V26_FIELDS, HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY
  ),
  nodeTuple("node-v33-detectors-v26-active-no-adblock",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V31_METHODOLOGY,
    HISTORICAL_NODE_V26_FIELDS, null
  ),
  // The node-detectors-v27 producer, with the November 16 lists and without
  // lists, closed to its exact source identity by the 2027-01 toolchain epoch:
  // the v31 methodology (adblock-rust 0.13.5, Playwright 1.65.0), the 3a2328d7
  // policy digest under tldts 7.4.16, node-detectors-v27
  // (policy-text-cross-check@14) and, for the list row, the frozen November 16
  // lists under adblock-rust 0.13.5.
  nodeTuple("node-v34-detectors-v27-active-lists-2026-11-16",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V31_METHODOLOGY,
    HISTORICAL_NODE_V27_FIELDS, HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY
  ),
  nodeTuple("node-v34-detectors-v27-active-no-adblock",
    HISTORICAL_NODE_V26_NORMALIZATION, HISTORICAL_NODE_V31_METHODOLOGY,
    HISTORICAL_NODE_V27_FIELDS, null
  ),
  // v35 used three list snapshots. The 2027-02 toolchain retires the
  // December 12 and no-list rows together, preserving all four identities.
  nodeTuple("node-v35-toolchain-2027-01-active-lists-2026-11-16",
    HISTORICAL_NODE_V35_NORMALIZATION, HISTORICAL_NODE_V35_METHODOLOGY,
    HISTORICAL_NODE_V27_FIELDS, HISTORICAL_R2_LISTS_2026_11_16_ADBLOCK_0_13_5_IDENTITY
  ),
  nodeTuple("node-v35-toolchain-2027-01-active-lists-2026-11-23",
    HISTORICAL_NODE_V35_NORMALIZATION, HISTORICAL_NODE_V35_METHODOLOGY,
    HISTORICAL_NODE_V27_FIELDS, HISTORICAL_R2_LISTS_2026_11_23_ADBLOCK_0_13_5_IDENTITY
  ),
  nodeTuple("node-v35-toolchain-2027-01-active-lists-2026-12-12",
    HISTORICAL_NODE_V35_NORMALIZATION, HISTORICAL_NODE_V35_METHODOLOGY,
    HISTORICAL_NODE_V27_FIELDS, HISTORICAL_R2_LISTS_2026_12_12_ADBLOCK_0_13_5_IDENTITY
  ),
  nodeTuple("node-v35-toolchain-2027-01-active-no-adblock",
    HISTORICAL_NODE_V35_NORMALIZATION, HISTORICAL_NODE_V35_METHODOLOGY,
    HISTORICAL_NODE_V27_FIELDS, null
  ),
  nodeTuple("node-v36-toolchain-2027-02-active-lists-2026-12-12",
    HISTORICAL_NODE_V36_NORMALIZATION, HISTORICAL_NODE_V36_METHODOLOGY,
    HISTORICAL_NODE_V28_FIELDS, HISTORICAL_R2_LISTS_2026_12_12_ADBLOCK_0_13_7_IDENTITY
  ),
  nodeTuple("node-v36-toolchain-2027-02-active-lists-2026-12-17",
    HISTORICAL_NODE_V36_NORMALIZATION, HISTORICAL_NODE_V36_METHODOLOGY,
    HISTORICAL_NODE_V28_FIELDS, HISTORICAL_R2_LISTS_2026_12_17_ADBLOCK_0_13_7_IDENTITY
  ),
  nodeTuple("node-v36-toolchain-2027-02-active-no-adblock",
    HISTORICAL_NODE_V36_NORMALIZATION, HISTORICAL_NODE_V36_METHODOLOGY,
    HISTORICAL_NODE_V28_FIELDS, null
  ),
  nodeTuple("node-v37-chromium-161-active-lists-2026-12-17",
    HISTORICAL_NODE_V36_NORMALIZATION, HISTORICAL_NODE_V37_METHODOLOGY,
    HISTORICAL_NODE_V28_FIELDS, HISTORICAL_R2_LISTS_2026_12_17_ADBLOCK_0_13_7_IDENTITY
  ),
  nodeTuple("node-v37-chromium-161-active-no-adblock",
    HISTORICAL_NODE_V36_NORMALIZATION, HISTORICAL_NODE_V37_METHODOLOGY,
    HISTORICAL_NODE_V28_FIELDS, null
  ),
  nodeTuple("node-v38-policy-spacing-active-lists-2026-12-17",
    HISTORICAL_NODE_V36_NORMALIZATION, HISTORICAL_NODE_V37_METHODOLOGY,
    HISTORICAL_NODE_V29_FIELDS, HISTORICAL_R2_LISTS_2026_12_17_ADBLOCK_0_13_7_IDENTITY
  ),
  nodeTuple("node-v38-policy-spacing-active-no-adblock",
    HISTORICAL_NODE_V36_NORMALIZATION, HISTORICAL_NODE_V37_METHODOLOGY,
    HISTORICAL_NODE_V29_FIELDS, null
  ),
  nodeTuple("node-v39-observation-active-lists-2026-12-17",
    HISTORICAL_NODE_V39_NORMALIZATION, HISTORICAL_NODE_V39_METHODOLOGY,
    HISTORICAL_NODE_V30_FIELDS, HISTORICAL_R2_LISTS_2026_12_17_ADBLOCK_0_13_7_IDENTITY
  ),
  nodeTuple("node-v39-observation-active-no-adblock",
    HISTORICAL_NODE_V39_NORMALIZATION, HISTORICAL_NODE_V39_METHODOLOGY,
    HISTORICAL_NODE_V30_FIELDS, null
  ),
  nodeTuple("node-v39-observation-active-lists-2026-12-21",
    HISTORICAL_NODE_V39_NORMALIZATION, HISTORICAL_NODE_V39_METHODOLOGY,
    HISTORICAL_NODE_V30_FIELDS, Object.freeze({
      source: "Brave default ad-block lists", lists: 31, fetchedAt: "2026-12-21T15:39:18.004Z",
      manifestDigest: "767196b5ff81f02a7c62ee0359a35180bd5da45717aa996818e2c9b461bce0c4",
      engineVersion: "adblock-rust-0.13.7"
    })
  ),
  nodeTuple("node-v40-active-lists-2026-12-21",
    HISTORICAL_NODE_V40_NORMALIZATION, HISTORICAL_NODE_V40_METHODOLOGY,
    HISTORICAL_NODE_V30_FIELDS, HISTORICAL_R2_LISTS_2026_12_21_ADBLOCK_0_13_11_IDENTITY
  ),
  ...ACTIVE_NODE_TUPLES
]);

function pageGraphTuple(
  id: string,
  normalizationVersion: string,
  trackerCatalog: Readonly<Toolchain["trackerCatalog"]>,
  // Closed rows take the frozen defaults. Only the active row may follow the
  // live constants: PAGEGRAPH_R2_PUBLIC_LIMITS derives its request ceiling from
  // MAX_RECORDED_REQUESTS, and the active methodology, registry, and ledger
  // follow the live PageGraph generation.
  active: {
    methodologyVersion: string;
    publicLimits: Readonly<typeof PAGEGRAPH_R2_PUBLIC_LIMITS>;
    detectorRegistry: DetectorRegistryIdentity;
    detectors: DetectorLedger;
  } = {
    methodologyVersion: HISTORICAL_PAGEGRAPH_R2_METHODOLOGY_VERSION,
    publicLimits: HISTORICAL_PAGEGRAPH_R2_PUBLIC_LIMITS_V1,
    detectorRegistry: HISTORICAL_PAGEGRAPH_REGISTRY,
    detectors: HISTORICAL_PAGEGRAPH_R2_EXPECTED_DETECTORS
  }
): PageGraphR2ProducerTuple {
  return Object.freeze({
    id,
    normalizationVersion,
    methodologyVersion: active.methodologyVersion,
    detectorRegistry: active.detectorRegistry,
    detectors: active.detectors,
    trackerCatalog,
    adblockIdentity: null,
    publicLimits: active.publicLimits,
    phaseOmissionContractVersion: null,
    runtimeIdentity: PAGEGRAPH_RUNTIME_IDENTITY
  });
}

export const PAGEGRAPH_R2_PRODUCER_TUPLES: readonly PageGraphR2ProducerTuple[] = Object.freeze([
  pageGraphTuple("pagegraph-v3", PAGEGRAPH_V3_NORMALIZATION, HISTORICAL_R2_2026_06_TRACKER_CATALOG),
  pageGraphTuple("pagegraph-v3-migrated", PAGEGRAPH_V3_MIGRATED_NORMALIZATION, HISTORICAL_R2_2026_06_TRACKER_CATALOG),
  pageGraphTuple("pagegraph-v4-dbb6", PAGEGRAPH_DBB6_NORMALIZATION, HISTORICAL_R2_2026_06_TRACKER_CATALOG),
  pageGraphTuple("pagegraph-v4-6e87", PAGEGRAPH_6E87_NORMALIZATION, HISTORICAL_R2_2026_06_TRACKER_CATALOG),
  pageGraphTuple("pagegraph-v4-5b1f", PAGEGRAPH_5B1F_NORMALIZATION, HISTORICAL_R2_2026_06_TRACKER_CATALOG),
  pageGraphTuple("pagegraph-v4-6131", PAGEGRAPH_6131_NORMALIZATION, HISTORICAL_R2_2026_06_TRACKER_CATALOG),
  pageGraphTuple("pagegraph-v4-68c3", PAGEGRAPH_68C3_NORMALIZATION, HISTORICAL_R2_2026_06_TRACKER_CATALOG),
  pageGraphTuple(
    "pagegraph-v4-b68c",
    HISTORICAL_ACCOUNTABILITY_V1_PAGEGRAPH_R2_NORMALIZATION_VERSION,
    HISTORICAL_ACCOUNTABILITY_V1_NODE_R2_TRACKER_CATALOG
  ),
  pageGraphTuple("pagegraph-v4-ec26", PAGEGRAPH_EC26_NORMALIZATION, HISTORICAL_R2_2026_08_TRACKER_CATALOG),
  pageGraphTuple(
    "pagegraph-v4-6c78-tldts749",
    PAGEGRAPH_6C78_TLDTS_749_NORMALIZATION,
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  pageGraphTuple("pagegraph-v4-6c78-tldts7410", HISTORICAL_PRE_V1_PAGEGRAPH_NORMALIZATION, HISTORICAL_R2_2026_08_TRACKER_CATALOG),
  pageGraphTuple("pagegraph-v4-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:980a41d7ebd83e46269be8565bfa4547185d2282415884d39b7592752064df26+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by the listener-attribution disclosure that node-detectors-v9
  // admitted; the public-string policy digest is shared by both observers.
  pageGraphTuple("pagegraph-v4-catalog-suffix-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:42735187d5a7121bacd36074418a138c64dfb0eb5575b5983a134398670e5384+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by the 2026-09 toolchain epoch, which moved the public-suffix engine
  // from tldts@7.4.10 to tldts@7.4.13 under the same policy digest.
  pageGraphTuple("pagegraph-v4-listener-warning-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.10+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by the four warnings the node-detectors-v10 measurement epoch
  // admitted (the v1 listener-withheld disclosure and the input probe's
  // unread-request, incomplete-test and stopped-navigation lines); the
  // public-string policy digest is shared by both observers.
  pageGraphTuple("pagegraph-v4-tldts7413-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:cb7064a154022024d8ffa25c110de6feff64f2b0ecbd375b14a24ff17105059d+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by public-string-policy-v4, the reviewed narrowing that generalizes
  // token-shaped private-suffix tenant labels and scrubs identifiers from
  // policy quotes; the public-string policy is shared by both observers.
  pageGraphTuple("pagegraph-v4-listener-withheld-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v3:b40a333af90f0b6a7bd1e5c702edcd7ef768167bc811ae20272a6e993cb83d51+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by node-detectors-v11, which admits the canvas.convertToBlob
  // fingerprint token and the worker-realm fingerprint loss warning; the
  // public-string policy is shared by both observers, although a PageGraph
  // import records no fingerprint events and never emits that warning. The
  // active row after it keeps the name of the first admission, as the
  // pagegraph-v4-listener-withheld-active row named one of four.
  pageGraphTuple("pagegraph-v4-public-string-policy-v4-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:359b216f1168c4caf2f107e9f5220cbab5e0da9b4dad686129922a9ab3e4e9bc+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by node-detectors-v12, which admits five fixed v1 warnings (the
  // storage-snapshot, consent-banner-check, policy-link-search,
  // CNAME-candidate and CNAME-lookup lines); the public-string policy is
  // shared by both observers, although a PageGraph import emits none of them.
  // The active row after it keeps the name of the first admission.
  pageGraphTuple("pagegraph-v4-convert-to-blob-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:63947670fad8ad7124d54586c139cb2bf1f96e4cfc75d8cd247cd8165b407366+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by the 2026-10 toolchain epoch, which moved the public-suffix engine
  // from tldts@7.4.13 to tldts@7.4.16 under the same policy digest.
  pageGraphTuple("pagegraph-v4-storage-snapshot-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.13+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by node-detectors-v15, which admits the two canvas evidence lines
  // of fingerprint-observer@7; the public-string policy is shared by both
  // observers, although a PageGraph import records no fingerprint events and
  // emits neither line.
  pageGraphTuple("pagegraph-v4-tldts7416-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:344fdfdf1404e1c1a6b287c18dfd098107da18bd3b6143b7c76d2db056391563+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by node-detectors-v21, which admits the line fingerprint-observer@10
  // writes for shared workers that ended at once; the public-string policy is
  // shared by both observers, although a PageGraph import records no
  // fingerprint events and never emits the line.
  pageGraphTuple("pagegraph-v4-canvas-evidence-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:bc719d41df186ae38fdb34695df43780a816d32b41068a6107cd35035269844e+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // Closed by the 2027-01 toolchain epoch, which moved the public-suffix engine
  // from tldts@7.4.16 to tldts@7.5.4 under the same policy digest.
  pageGraphTuple("pagegraph-v4-shared-worker-ended-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.4.16+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  // The 2027-02 toolchain changed the public-suffix engine for both observers.
  pageGraphTuple("pagegraph-v4-tldts754-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.5.4+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  pageGraphTuple("pagegraph-v4-tldts768-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:3a2328d7af1e870389650de03af6f4a0cc06561258ee8bd2b42ad6dba27ba1a1+tldts@7.6.8+pagegraph-request-evidence-v1+r2-http-status-compat-v1",
    HISTORICAL_R2_2026_08_TRACKER_CATALOG
  ),
  pageGraphTuple("pagegraph-v4-observation-active",
    "redaction-v4+allowlists-v3:269f631f04090ce582644ee3cf0e5c5b6bb425dc4929bc283607b808bc9322a9+public-string-policy-v4:cb72b53d117f52d37c8c77654d15465d6d0f4d365b9388d182507c09e69f1862+tldts@7.6.8+pagegraph-request-evidence-v2+r2-http-status-compat-v1",
    HISTORICAL_NODE_V30_FIELDS.trackerCatalog
  ),
  pageGraphTuple("pagegraph-v4-tldts7610-active", PAGEGRAPH_R2_NORMALIZATION_VERSION, ACTIVE_TRACKER_CATALOG, {
    methodologyVersion: PAGEGRAPH_R2_METHODOLOGY_VERSION,
    publicLimits: PAGEGRAPH_R2_PUBLIC_LIMITS,
    detectorRegistry: PAGEGRAPH_REGISTRY,
    detectors: PAGEGRAPH_R2_EXPECTED_DETECTORS
  })
]);

const FULL_GIT_SHA = /^[0-9a-f]{40}$/;

export class R2ProducerContractError extends Error {
  constructor(detail: string) {
    super(`producer-contract: ${detail}`);
    this.name = "R2ProducerContractError";
  }
}

/** Replay the exact active or historical producer row named by one public run. */
export function assertR2ProducerContract(run: ScanRunV2R2): void {
  if (run.provenance.observer === "node-playwright") {
    assertNodeProducerContract(run);
    return;
  }
  if (run.provenance.observer === "pagegraph-import") {
    assertPageGraphProducerContract(run);
    return;
  }
  throw new R2ProducerContractError(`retired or unknown observer ${run.provenance.observer}`);
}

function assertNodeProducerContract(run: ScanRunV2R2): void {
  if (!FULL_GIT_SHA.test(run.provenance.buildCommit)) {
    throw new R2ProducerContractError("Node build provenance is not a full lowercase Git SHA");
  }
  const tuple = NODE_R2_PRODUCER_TUPLES.find((candidate) => nodeTupleMatches(run, candidate));
  if (tuple === undefined) {
    throw new R2ProducerContractError("unknown Node producer tuple");
  }
  assertNodeDetectorLedger(run.detectors, tuple);
  assertNodePublicLimits(run, tuple.publicLimits);
}

export function nodeTupleMatches(run: ScanRunV2R2, tuple: NodeR2ProducerTuple): boolean {
  return (
    run.toolchain.normalizationVersion === tuple.normalizationVersion &&
    run.provenance.methodologyVersion === tuple.methodologyVersion &&
    canonicalJson(run.provenance.detectorRegistry) === canonicalJson(tuple.detectorRegistry) &&
    canonicalJson(detectorVersions(run.detectors)) === canonicalJson(tuple.detectorVersions) &&
    canonicalJson(run.toolchain.trackerCatalog) === canonicalJson(tuple.trackerCatalog) &&
    canonicalJson(braveListMeasurementIdentity(run.toolchain.adblock)) ===
      canonicalJson(braveListMeasurementIdentity(tuple.adblockIdentity)) &&
    canonicalJson(nodeRuntimeIdentity(run)) === canonicalJson(tuple.runtimeIdentity)
  );
}

/**
 * Drop the fetch timestamp from a Brave-list identity before comparing it.
 *
 * ONE DEFINITION, because this rule is asserted in two places that must not
 * drift: the Node producer tuple here, and the calibration analyzer's
 * `brave-list-revision-mismatch`. Those identities carry different fields --
 * calibration also records `catalogCommit`, `catalogDigest` and `rulesDigest`
 * -- so this strips by key rather than rebuilding a shape, and stays correct
 * for both.
 *
 * WHY `fetchedAt` IS NOT IDENTITY. `manifestDigest` is sha256 over every
 * source's url, byte length and sha256, so it fixes the rule bytes exactly. The
 * timestamp records only when the download happened, and
 * `scripts/fetch-brave-lists.mjs` stamps a fresh one on every run. Comparing it
 * asserted that two measurements against byte-identical rules were different
 * measurements: it made the weekly refresh fail on every run, and in the
 * calibration path it would retire a study over a refetch that changed nothing.
 *
 * NOT A WEAKENING. Everything that determines behaviour still compares exactly,
 * so a genuine rule change remains a new identity in both callers and still
 * demands a reviewed commit. `fetchedAt` stays on the wire as provenance.
 */
export function braveListMeasurementIdentity(
  identity: Record<string, unknown> | null | undefined
): Record<string, unknown> | null | undefined {
  if (identity === null || identity === undefined) return identity;
  const { fetchedAt: _fetchedAt, ...measured } = identity;
  return measured;
}

function detectorVersions(detectors: DetectorLedger): Readonly<Record<DetectorId, string>> {
  return Object.fromEntries(DETECTOR_IDS.map((id) => [id, detectors[id].version])) as Record<DetectorId, string>;
}

function nodeRuntimeIdentity(run: ScanRunV2R2): NodeR2ProducerTuple["runtimeIdentity"] {
  return {
    sourceArtifactDigest: run.provenance.sourceArtifactDigest === undefined ? "absent" : ("present" as never),
    automation: run.conditions.automation as "playwright-chromium",
    browserName: run.conditions.browser.name as "chromium",
    headless: run.conditions.headless as true,
    language: run.conditions.language === run.conditions.locale ? "matches-locale" : ("differs-from-locale" as never)
  };
}

function assertNodePublicLimits(
  run: ScanRunV2R2,
  limits: Readonly<typeof NODE_R2_PUBLIC_LIMITS>
): void {
  assertAtMost("phases", run.phases.length, limits.phases);
  assertAtMost("warnings", run.warnings.length, limits.warnings);
  assertAtMost("requests", run.evidence.requests.length, limits.requests);
  assertAtMost("cookie mutations", run.evidence.cookieMutations.length, limits.cookieMutations);
  assertAtMost("final cookies", run.evidence.cookiesFinal.length, limits.cookieRecords);
  assertAtMost("storage mutations", run.evidence.storageMutations.length, limits.storageMutations);
  assertAtMost("final storage", run.evidence.storageFinal.length, limits.storageRecords);
  assertAtMost("fingerprint events", run.evidence.fingerprintEvents.length, limits.fingerprintEvents);
  assertAtMost("fingerprint detections", run.evidence.fingerprintDetections.length, limits.fingerprintDetections);
  assertAtMost("CNAME cloaks", run.evidence.cnameCloaks.length, limits.cnameCloaks);
  assertAtMost("pixel events", run.evidence.pixelEvents.length, limits.pixelEvents);
  if (run.evidence.consent !== undefined) {
    assertAtMost(
      "consent observations",
      run.evidence.consent.verificationObservations.length,
      limits.consentObservations
    );
    if (run.evidence.consent.verificationFailureReason !== undefined) {
      throw new R2ProducerContractError("Node r2 consent cannot carry a free-form failure reason");
    }
  }
  if (run.evidence.privacyPolicy !== undefined) {
    assertAtMost("privacy-policy claims", run.evidence.privacyPolicy.claims.length, limits.policyClaims);
    assertAtMost(
      "privacy-policy mentioned entities",
      run.evidence.privacyPolicy.mentionedEntities.length,
      limits.policyEntities
    );
    assertAtMost(
      "privacy-policy unmentioned entities",
      run.evidence.privacyPolicy.unmentionedEntities.length,
      limits.policyEntities
    );
  }
}

function assertPageGraphProducerContract(run: ScanRunV2R2): void {
  if (!FULL_GIT_SHA.test(run.provenance.buildCommit)) {
    throw new R2ProducerContractError("PageGraph build provenance is not a full lowercase Git SHA");
  }
  const tuple = PAGEGRAPH_R2_PRODUCER_TUPLES.find((candidate) => pageGraphTupleMatches(run, candidate));
  if (tuple === undefined) {
    throw new R2ProducerContractError("unknown PageGraph producer tuple");
  }
  if (
    run.phases.length !== tuple.publicLimits.phases ||
    run.phases[0]?.phaseId !== 0 ||
    run.phases[0]?.kind !== "passive-load"
  ) {
    throw new R2ProducerContractError("PageGraph must carry exactly one passive-load phase");
  }
  assertAtMost("PageGraph requests", run.evidence.requests.length, tuple.publicLimits.requests);
  if (
    run.evidence.cookieMutations.length !== 0 ||
    run.evidence.cookiesFinal.length !== 0 ||
    run.evidence.storageMutations.length !== 0 ||
    run.evidence.storageFinal.length !== 0 ||
    run.evidence.fingerprintEvents.length !== 0 ||
    run.evidence.fingerprintDetections.length !== 0 ||
    run.evidence.cnameCloaks.length !== 0 ||
    run.evidence.pixelEvents.length !== 0 ||
    run.evidence.privacyPolicy !== undefined ||
    run.evidence.consent !== undefined
  ) {
    throw new R2ProducerContractError("PageGraph reports may carry request evidence only");
  }
}

export function pageGraphTupleMatches(run: ScanRunV2R2, tuple: PageGraphR2ProducerTuple): boolean {
  return (
    run.toolchain.normalizationVersion === tuple.normalizationVersion &&
    pageGraphMethodologyMatches(run.provenance.methodologyVersion, tuple.methodologyVersion) &&
    canonicalJson(run.provenance.detectorRegistry) === canonicalJson(tuple.detectorRegistry) &&
    canonicalJson(run.detectors) === canonicalJson(tuple.detectors) &&
    canonicalJson(run.toolchain.trackerCatalog) === canonicalJson(tuple.trackerCatalog) &&
    run.toolchain.adblock === tuple.adblockIdentity &&
    canonicalJson(pageGraphRuntimeIdentity(run)) === canonicalJson(tuple.runtimeIdentity)
  );
}

function pageGraphMethodologyMatches(value: string, base: string): boolean {
  const methodology = new RegExp(
    `^${escapeRegExp(base)}` +
      String.raw`\+crawl-[A-Za-z0-9][A-Za-z0-9._:+@/-]{0,127}` +
      String.raw`\+crawl-sha-[0-9a-f]{40}` +
      String.raw`\+schema-[A-Za-z0-9][A-Za-z0-9._:+@/-]{0,127}` +
      String.raw`\+sanitizer-[A-Za-z0-9][A-Za-z0-9._:+@/-]{0,127}$`
  );
  return methodology.test(value);
}

function pageGraphRuntimeIdentity(run: ScanRunV2R2): PageGraphR2ProducerTuple["runtimeIdentity"] {
  return {
    acquisition: run.provenance.acquisition as "upload",
    automation: run.conditions.automation as "brave-pagegraph",
    consent: run.conditions.consent as "observe",
    shields: run.conditions.shields as "off",
    keystrokeProbe: run.conditions.probes.keystroke as false,
    policyVisitProbe: run.conditions.probes.policyVisit as false,
    verificationFacts: run.verificationFacts === undefined ? "absent" : ("present" as never)
  };
}

const HISTORICAL_DETECTOR_STATUS_REASON_CODES = Object.freeze({
  partial: Object.freeze(["budget-unavailable", "load-failed", "scan-failed"]),
  skipped: Object.freeze([
    "probe-disabled",
    "budget-unavailable",
    "not-requested",
    "load-failed",
    "engine-unavailable"
  ]),
  unsupported: Object.freeze(["unsupported"]),
  failed: Object.freeze(["load-failed", "engine-unavailable", "scan-failed"])
} satisfies Readonly<Record<Exclude<DetectorStatus, "complete">, readonly string[]>>);

function assertNodeDetectorLedger(detectors: DetectorLedger, tuple: NodeR2ProducerTuple): void {
  for (const id of DETECTOR_IDS) {
    const entry = detectors[id];
    if (entry.version !== tuple.detectorVersions[id]) {
      throw new R2ProducerContractError(`unknown Node detector version for ${id}`);
    }
    if (entry.status === "complete") {
      if (entry.reason !== undefined) {
        throw new R2ProducerContractError(`incompatible Node detector status/reason for ${id}`);
      }
      continue;
    }
    if (entry.reason === undefined) {
      throw new R2ProducerContractError(`incompatible Node detector status/reason for ${id}`);
    }
    const compatible =
      tuple.detectorStatusContractVersion === "detector-status-v1"
        ? HISTORICAL_DETECTOR_STATUS_REASON_CODES[entry.status].includes(entry.reason)
        : isDetectorReasonCode(entry.reason) && isDetectorReasonForStatus(entry.status, entry.reason);
    if (!compatible) {
      throw new R2ProducerContractError(`incompatible Node detector status/reason for ${id}`);
    }
  }
}

function assertAtMost(label: string, actual: number, maximum: number): void {
  if (actual > maximum) throw new R2ProducerContractError(`${label} exceed producer cap ${maximum}`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

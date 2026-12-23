import { canonicalJson } from "./scan-report-v2-fingerprints";
import { sha256Hex } from "./sha256";
import {
  R2_NAVIGATION_STATUS_UNREPRESENTABLE
} from "./scan-report-v2-http-status";
import type {
  CaptureLossEntry,
  DetectorId,
  DetectorStatus,
  EvidenceFamily,
  ScanRunV2
} from "./scan-report-v2";
import type { DetectorReasonCode } from "./detector-status-contract";
import { FINGERPRINT_SHARED_WORKER_ENDED_DETAIL } from "./shared-worker-ended-at-once";

/**
 * The obligation contract the active detector epoch is published under.
 * detector-obligations-v2 (node-detectors-v12) is v1 with one more row, a
 * CNAME lookup that failed beside a found cloak. detector-obligations-v3
 * (node-detectors-v21) is v2 with one row widened: a partial fingerprint
 * detector may rest on the loss of shared workers that ended at once
 * (fingerprint-observer@10), which has its own capture-loss detail, as well as
 * on the observer's own. Every earlier accountability epoch hashed the v1 or
 * v2 registry into its registry digest, and a reader holds it to exactly
 * those rules (see detectorObligationViolations).
 */
export const DETECTOR_OBLIGATION_CONTRACT_VERSION = "detector-obligations-v3";
export const HISTORICAL_V2_DETECTOR_OBLIGATION_CONTRACT_VERSION = "detector-obligations-v2";
export const HISTORICAL_DETECTOR_OBLIGATION_CONTRACT_VERSION = "detector-obligations-v1";

/**
 * Exact producer registries governed by this obligation contract. Kept beside
 * the reader-safe rules so browser readers do not import the Node measurement
 * kernel merely to decide whether the rules apply. The former active epoch
 * remains enforced after a producer-version transition; only pre-accountability
 * registries are exempt.
 */
export const HISTORICAL_DETECTOR_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v3",
  detectorRegistryDigest: "ad2971a6c3eff3a0ba537529ba91cb28686a5101bf2f2c290e47c176cd23c38b"
});

export const HISTORICAL_SERVICE_ROLE_DETECTOR_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v4",
  detectorRegistryDigest: "100de91713270067dff4f5ecebeea61d330982c7a5aa33395bae3dd604adedd2"
});

/**
 * The single-day epoch that completed framework-wrapped visits and direct PDF
 * policies (fingerprint-observer@2). Closed when bounded-stack attribution
 * honesty revised the fingerprint observer to @3.
 */
export const HISTORICAL_WRAPPED_VISIT_DETECTOR_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v5",
  detectorRegistryDigest: "65547960bf03ca7d6d7b8279aa8b5ffed3a995bed2f36a64535d4179743ce204"
});

const HISTORICAL_NODE_V6_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v6",
  detectorRegistryDigest: "81866718b36e35239f0418cc543eee845660e686849da1b816d937a601c1528b"
});

const HISTORICAL_NODE_V7_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v7",
  detectorRegistryDigest: "e019df75386c8f89584f5d14b4b191fa00f76a4ddb88f79a5875e7d07c72c89b"
});

const HISTORICAL_NODE_V8_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v8",
  detectorRegistryDigest: "fcd25504e7d18811478b440fbd738a01cacfdb8e4811099edc5be62d84402947"
});

const HISTORICAL_NODE_V9_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v9",
  detectorRegistryDigest: "b15c8281f0db49b91a46427ffee63e44bf7bbbfc0a9878069c2bb1098b6d4715"
});

const HISTORICAL_NODE_V10_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v10",
  detectorRegistryDigest: "6f8d32c39564e962b50e18ac72c414752154d533df1d1157131feed703e55657"
});

const HISTORICAL_NODE_V11_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v11",
  detectorRegistryDigest: "80209bf72ba24bc29b3f3526fe4ed9cbc09c4e230fbdb3be0ad61092683ae22a"
});

const HISTORICAL_NODE_V12_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v12",
  detectorRegistryDigest: "30a670c81952b0bac4c9bf668867fbce6cb868e39b9ffd6a3970e3b605dcda88"
});

const HISTORICAL_NODE_V13_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v13",
  detectorRegistryDigest: "ee3fa1c032693bfc9203e2a1e6801d6c1687e3dd7c077f6c370b6630de525523"
});

const HISTORICAL_NODE_V14_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v14",
  detectorRegistryDigest: "f38208f66f7073b73f933c9c6315955e56332d3aa1eea3ef79b73268b9df35b6"
});

const HISTORICAL_NODE_V15_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v15",
  detectorRegistryDigest: "940c0c9e40976a953c24ee0919311d41901d531909ddad9ff3b7c25b294759e0"
});

const HISTORICAL_NODE_V16_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v16",
  detectorRegistryDigest: "fe7a02dd604ca07e3ac14ae34ee64605175325e367599930ffd1ce8dae68c129"
});

const HISTORICAL_NODE_V17_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v17",
  detectorRegistryDigest: "40b13770367bbb9e3e74c389110d5bca75a57fa803e46cb09b5a3ec69259b9f8"
});

const HISTORICAL_NODE_V18_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v18",
  detectorRegistryDigest: "5d13b8acc52693d727fe9c180d79301fc77fcd6b842eee5a1a749d6f40c0b95e"
});

const HISTORICAL_NODE_V19_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v19",
  detectorRegistryDigest: "c6d2528492151bc745e3e6a6248379e979383df6f952f92a95c3e1cdfb52942d"
});

const HISTORICAL_NODE_V20_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v20",
  detectorRegistryDigest: "30f7aa038ba10a9a0d94404a59023d47e3e0eac6dd358d66300ce7158a9ae75a"
});

const HISTORICAL_NODE_V21_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v21",
  detectorRegistryDigest: "8e5f425873260a8587984c38758831ed400128c9e3c89f4a0f144fdfd4b0a5f9"
});

const HISTORICAL_NODE_V22_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v22",
  detectorRegistryDigest: "e4367c5d88e33ccfa54b14e261c506202edecc05d74e38fa606a3a49364eff68"
});

const HISTORICAL_NODE_V23_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v23",
  detectorRegistryDigest: "643765c7f4cc7d017f023161d671d886b521e9ed5ad37c9fc761fd33882b093d"
});

const HISTORICAL_NODE_V24_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v24",
  detectorRegistryDigest: "24ac48817c142a88a9498c1de5b6104381c888c5d3a2b78f369672a03fe9ef1c"
});

const HISTORICAL_NODE_V25_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v25",
  detectorRegistryDigest: "601ebe3084f8066c5ebe90c090bc7254fb81f32f2d979aaf574e009805105a36"
});

const HISTORICAL_NODE_V26_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v26",
  detectorRegistryDigest: "43a70dc072ba80e54029b52bea3bfed49c232d9ae9b753c5d6649eee833c97c1"
});

const HISTORICAL_NODE_V27_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v27",
  detectorRegistryDigest: "2ac1c5c3eefb8acdbb28e13f1142b39d6f2518011c9f72cdde081859aa5d44e0"
});

const HISTORICAL_NODE_V28_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v28",
  detectorRegistryDigest: "67e4acc9b9b0d7959ee2307ae9a2e031124f37c812ae35912da62ece4fe7f0a4"
});

const HISTORICAL_NODE_V29_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v29",
  detectorRegistryDigest: "7b25b603420d82b9baccfda5471a0421449c7cff5b1d02642931575d1bc86a6e"
});

export const DETECTOR_OBLIGATION_TARGET_REGISTRY = Object.freeze({
  detectorRegistryVersion: "node-detectors-v30",
  detectorRegistryDigest: "7b8f68e79601f52cb80dccb301ea54e262c9754c14d305e9f250ebd234622bd3"
});

export const DETECTOR_OBLIGATION_TARGET_REGISTRIES = Object.freeze([
  HISTORICAL_DETECTOR_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_SERVICE_ROLE_DETECTOR_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_WRAPPED_VISIT_DETECTOR_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V6_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V7_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V8_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V9_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V10_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V11_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V12_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V13_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V14_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V15_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V16_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V17_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V18_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V19_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V20_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V21_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V22_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V23_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V24_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V25_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V26_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V27_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V28_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V29_OBLIGATION_TARGET_REGISTRY,
  DETECTOR_OBLIGATION_TARGET_REGISTRY
]);

type LossKind = CaptureLossEntry["kind"];

export type DetectorLossPhaseRule =
  | "detector-phase"
  | "captured-request-phase"
  | "fingerprint-coverage-phase";

export type DetectorLossObligation = Readonly<{
  family: EvidenceFamily;
  detail: string;
  kinds: readonly LossKind[];
  phaseRule: DetectorLossPhaseRule;
}>;

export type DetectorObligationRule = Readonly<{
  detector: DetectorId;
  status: Exclude<DetectorStatus, "complete">;
  reason: DetectorReasonCode;
  loss?: DetectorLossObligation;
  /**
   * detector-obligations-v3: a second causal loss that satisfies the rule in
   * place of `loss`. Absent from every v1 and v2 rule, so their registries
   * hash as they did.
   */
  alternativeLoss?: DetectorLossObligation;
  silent?: "probe-off" | "policy-unsupported" | "failed-page";
}>;

function freezeLoss(
  family: EvidenceFamily,
  detail: string,
  kinds: readonly LossKind[],
  phaseRule: DetectorLossPhaseRule
): DetectorLossObligation {
  return Object.freeze({
    family,
    detail,
    kinds: Object.freeze([...kinds]),
    phaseRule
  });
}

/**
 * The one row detector-obligations-v2 adds (node-detectors-v12): a lookup that
 * failed beside a found cloak. The cloak publishes, so the detector is
 * partial, with the failed lookups as its loss. Earlier producers failed the
 * detector there instead, so their epochs never admit it.
 */
const CNAME_LOOKUP_FAILED_BESIDE_CLOAK: DetectorObligationRule = Object.freeze({
  detector: "cname-uncloaking",
  status: "partial",
  reason: "scan-failed",
  loss: freezeLoss(
    "detector-output",
    "cname-lookups",
    ["dropped"],
    "detector-phase"
  )
});

/**
 * The partial fingerprint detector's scan-failed row as detector-obligations-v1
 * and v2 hold it: the observer's own loss, and nothing else.
 */
const FINGERPRINT_PARTIAL_SCAN_FAILED_V2: DetectorObligationRule = Object.freeze({
  detector: "fingerprint-heuristics",
  status: "partial",
  reason: "scan-failed",
  loss: freezeLoss(
    "fingerprinting",
    "fingerprint-observer",
    ["dropped"],
    "fingerprint-coverage-phase"
  )
});

/**
 * The one row detector-obligations-v3 widens (node-detectors-v21): the same
 * detector state may rest instead on the loss of shared workers that ended at
 * once (fingerprint-observer@10), recorded under their own detail at the same
 * phases. A visit whose only fingerprinting loss is such workers is partial
 * with that loss alone; earlier producers never recorded the detail, so their
 * epochs never admit it.
 */
const FINGERPRINT_PARTIAL_SCAN_FAILED_V3: DetectorObligationRule = Object.freeze({
  ...FINGERPRINT_PARTIAL_SCAN_FAILED_V2,
  alternativeLoss: freezeLoss(
    "fingerprinting",
    FINGERPRINT_SHARED_WORKER_ENDED_DETAIL,
    ["dropped"],
    "fingerprint-coverage-phase"
  )
});

/**
 * The detector-obligations-v2 registry (node-detectors-v12 to v20), in its
 * own order. The active registry and the v1 registry are derived from it, so
 * none can drift from it in a row they share; a test holds its digest to the
 * 502d1490...0f2b literal every v2 epoch recorded.
 */
export const HISTORICAL_V2_DETECTOR_OBLIGATION_REGISTRY: readonly DetectorObligationRule[] = Object.freeze([
  // Fingerprinting observations.
  Object.freeze({
    detector: "fingerprint-heuristics",
    status: "partial",
    reason: "load-failed",
    loss: freezeLoss(
      "fingerprinting",
      "fingerprint-observer",
      ["dropped"],
      "fingerprint-coverage-phase"
    )
  }),
  FINGERPRINT_PARTIAL_SCAN_FAILED_V2,
  Object.freeze({
    detector: "fingerprint-heuristics",
    status: "failed",
    reason: "load-failed",
    loss: freezeLoss(
      "fingerprinting",
      "fingerprint-observer",
      ["dropped"],
      "fingerprint-coverage-phase"
    )
  }),
  Object.freeze({
    detector: "fingerprint-heuristics",
    status: "failed",
    reason: "engine-unavailable",
    loss: freezeLoss(
      "fingerprinting",
      "fingerprint-observer",
      ["dropped"],
      "fingerprint-coverage-phase"
    )
  }),

  // Synthetic keystroke probe. Probe-off is the only intentionally silent
  // state; every attempted-but-incomplete probe identifies its exact loss.
  Object.freeze({
    detector: "keystroke-exfiltration",
    status: "skipped",
    reason: "probe-disabled",
    silent: "probe-off"
  }),
  Object.freeze({
    detector: "keystroke-exfiltration",
    status: "skipped",
    reason: "not-requested",
    silent: "probe-off"
  }),
  Object.freeze({
    detector: "keystroke-exfiltration",
    status: "partial",
    reason: "evidence-cap-reached",
    loss: freezeLoss(
      "detector-output",
      "keystroke-probe-capture",
      ["truncated"],
      "detector-phase"
    )
  }),
  ...(["budget-unavailable", "load-failed", "scan-failed"] as const).map((reason) =>
    Object.freeze({
      detector: "keystroke-exfiltration" as const,
      status: "partial" as const,
      reason,
      loss: freezeLoss(
        "detector-output",
        "keystroke-probe",
        ["timeout", "cap", "dropped"],
        "detector-phase"
      )
    })
  ),
  ...(["budget-unavailable", "load-failed"] as const).map((reason) =>
    Object.freeze({
      detector: "keystroke-exfiltration" as const,
      status: "skipped" as const,
      reason,
      loss: freezeLoss(
        "detector-output",
        "keystroke-probe",
        ["timeout", "cap", "dropped"],
        "detector-phase"
      )
    })
  ),
  ...(["load-failed", "engine-unavailable", "scan-failed"] as const).map((reason) =>
    Object.freeze({
      detector: "keystroke-exfiltration" as const,
      status: "failed" as const,
      reason,
      loss: freezeLoss(
        "detector-output",
        "keystroke-probe",
        ["dropped"],
        "detector-phase"
      )
    })
  ),

  // Bounded CNAME and pixel evidence.
  Object.freeze({
    detector: "cname-uncloaking",
    status: "partial",
    reason: "evidence-cap-reached",
    loss: freezeLoss(
      "detector-output",
      "cname-lookups",
      ["cap", "truncated"],
      "detector-phase"
    )
  }),
  CNAME_LOOKUP_FAILED_BESIDE_CLOAK,
  Object.freeze({
    detector: "cname-uncloaking",
    status: "skipped",
    reason: "budget-unavailable",
    loss: freezeLoss(
      "detector-output",
      "cname-lookups",
      ["cap", "timeout"],
      "detector-phase"
    )
  }),
  Object.freeze({
    detector: "cname-uncloaking",
    status: "failed",
    reason: "scan-failed",
    loss: freezeLoss(
      "detector-output",
      "cname-lookups",
      ["dropped"],
      "detector-phase"
    )
  }),
  Object.freeze({
    detector: "pixel-events",
    status: "partial",
    reason: "evidence-cap-reached",
    loss: freezeLoss(
      "detector-output",
      "pixel-decode",
      ["cap", "truncated"],
      "captured-request-phase"
    )
  }),
  Object.freeze({
    detector: "pixel-events",
    status: "partial",
    reason: "scan-failed",
    loss: freezeLoss(
      "detector-output",
      "pixel-decode",
      ["dropped"],
      "captured-request-phase"
    )
  }),

  // Consent is always-on for active r2 output. Every incomplete observation
  // therefore identifies the banner coverage that was lost.
  ...([
    ["partial", "budget-unavailable"],
    ["partial", "load-failed"],
    ["partial", "scan-failed"],
    ["skipped", "budget-unavailable"],
    ["skipped", "load-failed"],
    ["failed", "engine-unavailable"],
    ["failed", "scan-failed"]
  ] as const).map(([status, reason]) =>
    Object.freeze({
      detector: "consent-banner" as const,
      status,
      reason,
      loss: freezeLoss(
        "detector-output",
        "consent-banner",
        ["cap", "timeout", "dropped"],
        "detector-phase"
      )
    })
  ),

  // Policy exceptions are deliberately narrow. Disabled/not-requested and a
  // genuine no-link outcome need no loss; HTTP/interstitial pages deliberately
  // suppress a vendor policy visit. An unverified page is not such an
  // exception and must carry policy-visit loss.
  Object.freeze({
    detector: "privacy-policy",
    status: "skipped",
    reason: "probe-disabled",
    silent: "probe-off"
  }),
  Object.freeze({
    detector: "privacy-policy",
    status: "skipped",
    reason: "not-requested",
    silent: "probe-off"
  }),
  Object.freeze({
    detector: "privacy-policy",
    status: "unsupported",
    reason: "unsupported",
    silent: "policy-unsupported"
  }),
  Object.freeze({
    detector: "privacy-policy",
    status: "skipped",
    reason: "load-failed",
    silent: "failed-page",
    loss: freezeLoss(
      "detector-output",
      "policy-visit",
      ["dropped", "timeout"],
      "detector-phase"
    )
  }),
  Object.freeze({
    detector: "privacy-policy",
    status: "skipped",
    reason: "evidence-cap-reached",
    loss: freezeLoss(
      "detector-output",
      "policy-link-candidates",
      ["truncated", "cap"],
      "detector-phase"
    )
  }),
  Object.freeze({
    detector: "privacy-policy",
    status: "skipped",
    reason: "budget-unavailable",
    loss: freezeLoss(
      "detector-output",
      "policy-visit",
      ["cap", "timeout"],
      "detector-phase"
    )
  }),
  Object.freeze({
    detector: "privacy-policy",
    status: "failed",
    reason: "load-failed",
    loss: freezeLoss(
      "detector-output",
      "policy-visit",
      ["dropped", "timeout"],
      "detector-phase"
    )
  }),
  Object.freeze({
    detector: "privacy-policy",
    status: "failed",
    reason: "scan-failed",
    loss: freezeLoss(
      "detector-output",
      "policy-visit",
      ["dropped"],
      "detector-phase"
    )
  })
]);

/**
 * Immutable causal registry for the active Node detector epoch,
 * detector-obligations-v3: the v2 registry, in its order, with the partial
 * fingerprint detector's scan-failed row widened.
 *
 * Absence from this registry is meaningful: the active producer may not emit
 * that non-complete status/reason tuple. A generic reader can therefore reject
 * a structurally valid but semantically invented detector outcome.
 */
export const DETECTOR_OBLIGATION_REGISTRY: readonly DetectorObligationRule[] = Object.freeze(
  HISTORICAL_V2_DETECTOR_OBLIGATION_REGISTRY.map((rule) =>
    rule === FINGERPRINT_PARTIAL_SCAN_FAILED_V2 ? FINGERPRINT_PARTIAL_SCAN_FAILED_V3 : rule
  )
);

export const DETECTOR_OBLIGATION_REGISTRY_DIGEST = sha256Hex(
  canonicalJson({
    version: DETECTOR_OBLIGATION_CONTRACT_VERSION,
    rules: DETECTOR_OBLIGATION_REGISTRY
  })
);

/** The digest every v2 epoch (node-detectors-v12 to v20) hashed into its registry digest. */
export const HISTORICAL_V2_DETECTOR_OBLIGATION_REGISTRY_DIGEST = sha256Hex(
  canonicalJson({
    version: HISTORICAL_V2_DETECTOR_OBLIGATION_CONTRACT_VERSION,
    rules: HISTORICAL_V2_DETECTOR_OBLIGATION_REGISTRY
  })
);

/**
 * The detector-obligations-v1 registry: the v2 one without the row v2 added,
 * in the same order. Derived rather than restated, so the two cannot drift
 * apart in any row they share; a test holds its digest to the
 * fb8bd077...22a3 literal every closed accountability epoch recorded.
 */
export const HISTORICAL_DETECTOR_OBLIGATION_REGISTRY: readonly DetectorObligationRule[] = Object.freeze(
  HISTORICAL_V2_DETECTOR_OBLIGATION_REGISTRY.filter((rule) => rule !== CNAME_LOOKUP_FAILED_BESIDE_CLOAK)
);

type ObligationContract = Readonly<{
  version: string;
  rulesByTuple: ReadonlyMap<string, DetectorObligationRule>;
}>;

function obligationContract(version: string, rules: readonly DetectorObligationRule[]): ObligationContract {
  return Object.freeze({
    version,
    rulesByTuple: new Map(
      rules.map((rule) => [`${rule.detector}\u0000${rule.status}\u0000${rule.reason}`, rule])
    )
  });
}

const ACTIVE_OBLIGATION_CONTRACT = obligationContract(
  DETECTOR_OBLIGATION_CONTRACT_VERSION,
  DETECTOR_OBLIGATION_REGISTRY
);
const HISTORICAL_V2_OBLIGATION_CONTRACT = obligationContract(
  HISTORICAL_V2_DETECTOR_OBLIGATION_CONTRACT_VERSION,
  HISTORICAL_V2_DETECTOR_OBLIGATION_REGISTRY
);
const HISTORICAL_OBLIGATION_CONTRACT = obligationContract(
  HISTORICAL_DETECTOR_OBLIGATION_CONTRACT_VERSION,
  HISTORICAL_DETECTOR_OBLIGATION_REGISTRY
);

/**
 * The target epochs whose registry digest hashed detector-obligations-v1.
 * Each is held to that registry alone: a closed producer never emitted a row
 * a later contract adds, so admitting one would widen what its reports may
 * say after the fact. An epoch that adopts a later contract must stay listed
 * under the one it was published with when the contract moves again.
 */
const DETECTOR_OBLIGATIONS_V1_TARGET_REGISTRIES: ReadonlySet<object> = new Set([
  HISTORICAL_DETECTOR_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_SERVICE_ROLE_DETECTOR_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_WRAPPED_VISIT_DETECTOR_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V6_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V7_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V8_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V9_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V10_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V11_OBLIGATION_TARGET_REGISTRY
]);

/** The target epochs whose registry digest hashed detector-obligations-v2, each held to it alone. */
const DETECTOR_OBLIGATIONS_V2_TARGET_REGISTRIES: ReadonlySet<object> = new Set([
  HISTORICAL_NODE_V12_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V13_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V14_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V15_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V16_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V17_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V18_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V19_OBLIGATION_TARGET_REGISTRY,
  HISTORICAL_NODE_V20_OBLIGATION_TARGET_REGISTRY
]);

type ObligationEpoch = Readonly<{ detectorRegistryVersion: string; detectorRegistryDigest: string }>;

function obligationContractFor(epoch: ObligationEpoch): ObligationContract {
  const target = DETECTOR_OBLIGATION_TARGET_REGISTRIES.find(
    (candidate) =>
      candidate.detectorRegistryVersion === epoch.detectorRegistryVersion &&
      candidate.detectorRegistryDigest === epoch.detectorRegistryDigest
  );
  if (!target) {
    throw new Error(
      `${epoch.detectorRegistryVersion} ${epoch.detectorRegistryDigest} is not a detector obligation target epoch`
    );
  }
  if (DETECTOR_OBLIGATIONS_V1_TARGET_REGISTRIES.has(target)) return HISTORICAL_OBLIGATION_CONTRACT;
  if (DETECTOR_OBLIGATIONS_V2_TARGET_REGISTRIES.has(target)) return HISTORICAL_V2_OBLIGATION_CONTRACT;
  return ACTIVE_OBLIGATION_CONTRACT;
}

/** The obligation contract version a target epoch is held to. */
export function detectorObligationContractVersion(epoch: ObligationEpoch): string {
  return obligationContractFor(epoch).version;
}

function isFailedPage(run: ScanRunV2): boolean {
  return (
    (run.qualityFacts.status !== null && run.qualityFacts.status >= 400) ||
    run.qualityFacts.botWallTitleMatched ||
    run.qualityFacts.captureLoss.some(
      (loss) => loss.detail === R2_NAVIGATION_STATUS_UNREPRESENTABLE
    )
  );
}

function silentRuleSatisfied(rule: DetectorObligationRule, run: ScanRunV2): boolean {
  const entry = run.detectors[rule.detector];
  if (rule.silent === "probe-off") {
    const off =
      rule.detector === "keystroke-exfiltration"
        ? !run.conditions.probes.keystroke
        : rule.detector === "privacy-policy"
          ? !run.conditions.probes.policyVisit
          : false;
    return off && entry.phaseId === undefined;
  }
  if (rule.silent === "policy-unsupported") {
    return (
      run.conditions.probes.policyVisit &&
      entry.phaseId === undefined &&
      run.evidence.privacyPolicy === undefined
    );
  }
  if (rule.silent === "failed-page") {
    return (
      run.conditions.probes.policyVisit &&
      entry.phaseId === undefined &&
      run.evidence.privacyPolicy === undefined &&
      isFailedPage(run)
    );
  }
  return false;
}

function exactCausalLoss(
  run: ScanRunV2,
  detector: DetectorId,
  obligation: DetectorLossObligation
): CaptureLossEntry | undefined {
  return run.qualityFacts.captureLoss.find(
    (loss) =>
      !loss.detail?.startsWith("public-") &&
      loss.family === obligation.family &&
      loss.detail === obligation.detail &&
      lossPhaseMatches(run, detector, loss, obligation.phaseRule) &&
      obligation.kinds.includes(loss.kind)
  );
}

function lossPhaseMatches(
  run: ScanRunV2,
  detector: DetectorId,
  loss: CaptureLossEntry,
  rule: DetectorLossPhaseRule
): boolean {
  if (rule === "detector-phase") {
    return loss.phaseId === (run.detectors[detector].phaseId ?? null);
  }

  if (rule === "fingerprint-coverage-phase") {
    const detectorPhaseId = run.detectors[detector].phaseId;
    if (loss.phaseId === null || detectorPhaseId === undefined) return false;
    const detectorPhase = run.phases.find(
      (candidate) => candidate.phaseId === detectorPhaseId
    );
    const lossPhase = run.phases.find(
      (candidate) => candidate.phaseId === loss.phaseId
    );
    if (
      !detectorPhase ||
      !lossPhase ||
      (detectorPhase.kind !== "passive-load" &&
        detectorPhase.kind !== "consent-interaction")
    ) {
      return false;
    }
    if (loss.phaseId === detectorPhaseId) return true;
    return (
      detectorPhase.kind === "consent-interaction" &&
      lossPhase.kind === "passive-load" &&
      lossPhase.endedAtMs <= detectorPhase.startedAtMs
    );
  }

  if (loss.phaseId === null) return false;
  const phase = run.phases.find((candidate) => candidate.phaseId === loss.phaseId);
  return (
    phase !== undefined &&
    phase.kind !== "policy-analysis" &&
    run.evidence.requests.some((request) => request.phaseId === loss.phaseId)
  );
}

/**
 * Validate only an explicitly named obligation epoch. Historical detector
 * registries remain readable under their frozen semantics.
 */
export function detectorObligationViolations(
  run: ScanRunV2,
  label: string,
  epoch: ObligationEpoch
): string[] {
  if (
    run.provenance.detectorRegistry.version !== epoch.detectorRegistryVersion ||
    run.provenance.detectorRegistry.digest !== epoch.detectorRegistryDigest
  ) {
    return [];
  }

  const contract = obligationContractFor(epoch);
  const violations: string[] = [];
  for (const [detector, entry] of Object.entries(run.detectors) as Array<
    [DetectorId, ScanRunV2["detectors"][DetectorId]]
  >) {
    if (entry.status === "complete") continue;
    const rule = contract.rulesByTuple.get(
      `${detector}\u0000${entry.status}\u0000${entry.reason ?? ""}`
    );
    if (!rule) {
      violations.push(
        `${label}: detector ${detector} uses an outcome outside ${contract.version}`
      );
      continue;
    }
    if (rule.silent !== undefined && silentRuleSatisfied(rule, run)) continue;
    if (rule.loss && exactCausalLoss(run, detector, rule.loss)) continue;
    if (rule.alternativeLoss && exactCausalLoss(run, detector, rule.alternativeLoss)) continue;
    if (rule.silent !== undefined && rule.loss === undefined) {
      violations.push(
        `${label}: detector ${detector} does not satisfy its ${rule.silent} exception`
      );
      continue;
    }
    {
      const phase = entry.phaseId ?? null;
      violations.push(
        `${label}: detector ${detector} lacks causal ${rule.loss?.family ?? "unknown"}/${rule.loss?.detail ?? "unknown"} loss under ${rule.loss?.phaseRule ?? "unknown"} (detector phase ${phase})`
      );
    }
  }
  return violations;
}

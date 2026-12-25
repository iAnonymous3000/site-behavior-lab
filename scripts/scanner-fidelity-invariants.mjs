// Historical fidelity observations and evidence-budget rules for v1 and v2.
// Keep request counts and run selection specific to the wire generation.
const HISTORICAL_EVIDENCE_BOUND_BUDGET_REGISTRIES = new Set([
  "node-detectors-v2\u00001961b4197b649b6eb8028f95a9f2f6b28973b7427178b23e661017da7ed0c7c4",
  "node-detectors-v2\u00004f4bf67ce216d0a5c173ae2d1a1ddb79bac3c7699c04e6900908350ee4f5bdc5"
]);

/**
 * The frozen node-detectors-v2 producers overloaded budget-unavailable for a
 * small set of fixed evidence ceilings. Preserve those exact historical wires,
 * but never extend the exception to the active detector epoch.
 */
export function detectorBudgetIsEvidenceBound(registry, id, entry, losses) {
  if (
    !registry ||
    !HISTORICAL_EVIDENCE_BOUND_BUDGET_REGISTRIES.has(
      `${registry.version}\u0000${registry.digest}`
    ) ||
    entry?.reason !== "budget-unavailable"
  ) {
    return false;
  }

  const hasLoss = (kind, detail) =>
    losses.some(
      (loss) =>
        loss?.family === "detector-output" &&
        loss?.kind === kind &&
        loss?.detail === detail
    );

  if (id === "cname-uncloaking") {
    return entry?.status === "partial" && hasLoss("cap", "cname-lookups");
  }
  if (id === "keystroke-exfiltration") {
    return (
      entry?.status === "partial" &&
      hasLoss("truncated", "keystroke-probe-capture")
    );
  }
  if (id === "privacy-policy") {
    return (
      entry?.status === "skipped" &&
      hasLoss("truncated", "policy-link-candidates") &&
      hasLoss("cap", "policy-visit")
    );
  }
  return false;
}

function runsOf(wire) {
  if (wire?.schemaVersion === 2) {
    if (wire.reportType === "comparison") {
      return [
        { run: wire.baseline, tag: "baseline" },
        { run: wire.variant, tag: "variant" }
      ];
    }
    return [{ run: wire.run, tag: "run" }];
  }
  // A v1 comparison nests two complete flat v1 reports; the original smoke
  // never descended into them, so every comparison scan passed unexamined.
  if (wire?.reportType === "comparison") {
    return [
      { run: wire.baseline, tag: "baseline" },
      { run: wire.variant, tag: "variant" }
    ];
  }
  return [{ run: wire, tag: "report" }];
}

function countsOf(wire, run) {
  return wire?.schemaVersion === 2 ? run?.summary?.counts : run?.summary;
}

/**
 * The request array, versioned in the seam like runsOf/countsOf.
 *
 * Returns null when the run has no usable request evidence. This used to be an
 * inline version check with `Array.isArray(requests) ? requests : []`, which is
 * the same shape the header above describes for counts: a missing v2 block
 * became an empty set instead of a failure. An empty set is worse here than a
 * zero was there, because jaccard() of two empty sets is 1 -- PERFECT
 * agreement. An A/A study whose evidence never loaded scored as its best
 * possible result.
 */
function requestsOf(wire, run) {
  const requests = wire?.schemaVersion === 2 ? run?.evidence?.requests : run?.requests;
  return Array.isArray(requests) ? requests : null;
}

function armObservation(wire, run) {
  const counts = countsOf(wire, run);
  const requests = requestsOf(wire, run);
  // null, never []. classifyObservation refuses a non-array set, so an arm with
  // unusable request evidence is excluded rather than scored.
  const thirdPartyDomains =
    requests === null
      ? null
      : [
          ...new Set(
            requests
              .filter((request) => request?.thirdParty === true && typeof request.domain === "string")
              .map((request) => request.domain)
          )
        ].sort();
  return {
    schemaVersion: wire?.schemaVersion ?? null,
    reportType: wire?.reportType ?? null,
    runOutcome: run?.quality?.run?.outcome ?? null,
    requestOutcome: run?.quality?.byFamily?.requests?.outcome ?? null,
    counts: {
      totalRequests: counts?.totalRequests ?? null,
      thirdPartyRequests: counts?.thirdPartyRequests ?? null,
      knownTrackerRequests: counts?.knownTrackerRequests ?? null,
      thirdPartyDomains: counts?.thirdPartyDomains ?? null
    },
    thirdPartyDomains,
    producerRuntime: {
      buildCommit: run?.provenance?.buildCommit ?? null,
      observer: run?.provenance?.observer ?? null,
      methodologyVersion: run?.provenance?.methodologyVersion ?? null,
      detectorRegistry: run?.provenance?.detectorRegistry ?? null,
      fingerprints: {
        execution: run?.fingerprints?.execution ?? null,
        measurementEnvironment: run?.fingerprints?.measurementEnvironment ?? null,
        condition: run?.fingerprints?.condition ?? null
      },
      runtime: {
        automation: run?.conditions?.automation ?? null,
        browser: run?.conditions?.browser ?? null,
        device: run?.conditions?.device ?? null,
        locale: run?.conditions?.locale ?? null,
        language: run?.conditions?.language ?? null,
        timezone: run?.conditions?.timezone ?? null,
        egress: run?.conditions?.egress ?? null,
        headless: run?.conditions?.headless ?? null
      }
    }
  };
}

/** Privacy-reduced, two-arm-aware observation used by the fidelity receipt. */
export function fidelityObservationOf(wire) {
  const comparison = wire?.reportType === "comparison";
  const arms = Object.fromEntries(
    runsOf(wire).map(({ run, tag }) => [comparison ? tag : "run", armObservation(wire, run)])
  );
  return {
    schemaVersion: wire?.schemaVersion ?? null,
    reportType: comparison ? "comparison" : "single",
    arms,
    order:
      wire?.schemaVersion === 2 && wire?.experiment?.kind === "intervention"
        ? wire.experiment.order
        : null
  };
}

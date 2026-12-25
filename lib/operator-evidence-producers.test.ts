import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ScriptExports = Record<string, any>;
const nativeImport = new Function("specifier", "return import(specifier)") as (
  specifier: string
) => Promise<ScriptExports>;

function script(name: string) {
  return nativeImport(
    pathToFileURL(path.join(process.cwd(), "scripts", name)).href
  );
}

const CANDIDATE = "a".repeat(40);
const DEPLOYMENT = "b".repeat(40);
const DIGEST = "f".repeat(64);

test("operator evidence byte format is canonical and rejects cosmetic rewrites", async () => {
  const {
    parseCanonicalEvidence,
    serializeCanonicalEvidence
  } = await script("operator-evidence-common.mjs");
  const bytes = serializeCanonicalEvidence({
    z: [2, 1],
    a: { second: true, first: "value" }
  });
  assert.equal(bytes, '{"a":{"first":"value","second":true},"z":[2,1]}\n');
  assert.deepEqual(parseCanonicalEvidence(bytes), {
    a: { first: "value", second: true },
    z: [2, 1]
  });
  assert.throws(
    () => parseCanonicalEvidence('{"z":[2,1],"a":{"first":"value","second":true}}\n'),
    /not in canonical evidence serialization/
  );
});

function wafPolicy() {
  return {
    provider: "cloudflare",
    ruleId: "scan-api-rate-limit",
    ruleVersion: "2026-08-01",
    requestLimit: 10,
    windowSeconds: 10,
    mitigationTimeoutSeconds: 10,
    routes: [
      {
        id: "get-admission",
        method: "GET",
        path: "/api/scan/admission"
      },
      {
        id: "post-admission",
        method: "POST",
        path: "/api/scan"
      }
    ]
  };
}

function wafRequestRef(value: string) {
  const normalized = value.split("-", 1)[0].toLowerCase();
  return `sha256:${createHash("sha256")
    .update(`site-behavior-lab-waf-request-correlation-v1\u0000${normalized}`)
    .digest("hex")}`;
}

function wafProbes() {
  const observations = (requestId: string) =>
    Array.from({ length: 11 }, (_, index) => ({
      ordinal: index + 1,
      status: index === 10 ? 429 : 400,
      retryAfterSeconds: index === 10 ? 10 : null,
      providerRequestRef: index === 10 ? wafRequestRef(requestId) : null
    }));
  return [
    {
      routeId: "get-admission",
      startedAt: "2026-08-01T00:00:00.000Z",
      completedAt: "2026-08-01T00:00:01.000Z",
      observations: observations("89ABCDEF01234567-SJC")
    },
    {
      routeId: "post-admission",
      startedAt: "2026-08-01T00:00:12.000Z",
      completedAt: "2026-08-01T00:00:13.000Z",
      observations: observations("0123456789ABCDEF-IAD")
    }
  ];
}

function wafProviderEventsExport() {
  return {
    tool: {
      name: "cloudflare-security-events-exporter",
      version: "1.0.0"
    },
    query: {
      provider: "cloudflare",
      zoneId: "zone-sensitive-id",
      startedAt: "2026-07-31T23:59:59.000Z",
      endedAt: "2026-08-01T00:00:13.050Z"
    },
    exportedAt: "2026-08-01T00:00:13.075Z",
    events: [
      {
        ruleId: "scan-api-rate-limit",
        method: "GET",
        path: "/api/scan/admission",
        action: "block",
        timestamp: "2026-08-01T00:00:00.900Z",
        requestId: "89abcdef01234567"
      },
      {
        ruleId: "scan-api-rate-limit",
        method: "POST",
        path: "/api/scan",
        action: "block",
        timestamp: "2026-08-01T00:00:12.900Z",
        requestId: "0123456789abcdef"
      }
    ]
  };
}

test("WAF receipt proves two isolated exact eleventh-request ceilings and derives its digest", async () => {
  const {
    buildWafCeilingEvidence,
    buildWafProbeTranscript,
    serializeWafCeilingEvidence,
    serializeWafProbeTranscript,
    validateWafCeilingEvidence,
    WAF_PROVIDER_EVENTS_EXPORT_MAX_BYTES
  } = await script("waf-ceiling-evidence-lib.mjs");
  const transcript = buildWafProbeTranscript({
    candidateCommit: CANDIDATE,
    deploymentCommit: DEPLOYMENT,
    recordedAt: "2026-08-01T00:00:13.000Z",
    rulePolicy: wafPolicy(),
    probes: wafProbes()
  });
  const probeTranscriptBytes = serializeWafProbeTranscript(transcript);
  const providerEventsExportBytes = `${JSON.stringify(
    wafProviderEventsExport(),
    null,
    2
  )}\n`;
  const receipt = buildWafCeilingEvidence({
    probeTranscriptBytes,
    providerEventsExportBytes
  });
  const wafVerdict = validateWafCeilingEvidence(receipt);
  assert.equal(wafVerdict.ok, true);
  const { validateWafProbeTranscript } = await script("waf-ceiling-evidence-lib.mjs");
  for (const verdict of [
    validateWafProbeTranscript({ ...transcript, rulePolicy: null }),
    validateWafCeilingEvidence({ ...receipt, rulePolicy: null })
  ]) {
    assert.equal(verdict.ok, false);
    assert.match(verdict.problems.join(" "), /rulePolicy must be an object/);
  }
  assert.match(wafVerdict.bindings.probeTranscriptDigest, /^[0-9a-f]{64}$/);
  assert.match(
    wafVerdict.bindings.providerEventsExportDigest,
    /^[0-9a-f]{64}$/
  );
  assert.equal(receipt.capturedAt, "2026-08-01T00:00:13.075Z");
  assert.equal(
    wafVerdict.bindings.effectiveSourceObservedAt,
    "2026-08-01T00:00:13.075Z"
  );
  assert.match(receipt.wafRulesDigest, /^[0-9a-f]{64}$/);
  assert.match(receipt.providerEventReadbackDigest, /^[0-9a-f]{64}$/);
  assert.equal(
    receipt.sourceArtifacts.providerEventsExport.digest,
    `sha256:${createHash("sha256")
      .update(providerEventsExportBytes)
      .digest("hex")}`
  );
  assert.match(
    receipt.sourceArtifacts.providerEventsExport.query.zoneRef,
    /^sha256:[0-9a-f]{64}$/
  );
  assert.doesNotMatch(
    serializeWafCeilingEvidence(receipt),
    /zone-sensitive-id|89abcdef01234567|0123456789abcdef|clientIp|rawUrl|secret=value/
  );
  assert.equal(serializeWafCeilingEvidence(receipt).endsWith("\n"), true);

  const randomDigest = structuredClone(receipt);
  randomDigest.wafRulesDigest = DIGEST;
  const digestVerdict = validateWafCeilingEvidence(randomDigest);
  assert.equal(digestVerdict.ok, false);
  assert.match(digestVerdict.problems.join(" "), /exact canonical rulePolicy bytes/);

  const randomReadbackDigest = structuredClone(receipt);
  randomReadbackDigest.providerEventReadbackDigest = DIGEST;
  assert.match(
    validateWafCeilingEvidence(randomReadbackDigest).problems.join(" "),
    /exact canonical provider Security Events readback bytes/
  );

  const earlyLimit = structuredClone(receipt);
  earlyLimit.probes[0].observations[9].status = 429;
  assert.match(
    validateWafCeilingEvidence(earlyLimit).problems.join(" "),
    /must not be rate limited before request 11/
  );

  const acceptedInvalidPost = structuredClone(receipt);
  acceptedInvalidPost.probes[1].observations[0].status = 202;
  assert.match(
    validateWafCeilingEvidence(acceptedInvalidPost).problems.join(" "),
    /must be exactly 400 for the fixed invalid POST probe/
  );

  const substitutedPostBodyDigest = structuredClone(receipt);
  substitutedPostBodyDigest.postProbeBodyDigest = `sha256:${"0".repeat(64)}`;
  assert.match(
    validateWafCeilingEvidence(substitutedPostBodyDigest).problems.join(" "),
    /postProbeBodyDigest must be exactly/
  );

  const sharedWindow = structuredClone(receipt);
  sharedWindow.probes[1].startedAt = "2026-08-01T00:00:02.000Z";
  assert.match(
    validateWafCeilingEvidence(sharedWindow).problems.join(" "),
    /must start after the GET route/
  );

  const applicationLimiter = structuredClone(receipt);
  applicationLimiter.providerEventReadback.events[1].ruleId =
    "application-rate-limiter";
  assert.match(
    validateWafCeilingEvidence(applicationLimiter).problems.join(" "),
    /ruleId must be exactly scan-api-rate-limit/
  );

  const movingProviderEvent = structuredClone(receipt);
  movingProviderEvent.providerEventReadback.events[0].clientIp = "192.0.2.1";
  assert.match(
    validateWafCeilingEvidence(movingProviderEvent).problems.join(" "),
    /must contain exactly .*providerRequestRef/
  );

  const relabeledFreshness = structuredClone(receipt);
  relabeledFreshness.capturedAt = "2026-08-01T00:00:14.000Z";
  assert.match(
    validateWafCeilingEvidence(relabeledFreshness).problems.join(" "),
    /capturedAt must exactly equal the effective source observation time/
  );

  const secretBearingExport = wafProviderEventsExport();
  (secretBearingExport.events[0] as Record<string, unknown>).clientIp =
    "192.0.2.1";
  assert.throws(
    () =>
      buildWafCeilingEvidence({
        probeTranscriptBytes,
        providerEventsExportBytes: `${JSON.stringify(secretBearingExport)}\n`
      }),
    /must contain exactly .*requestId/
  );

  const unrelatedConcurrentExport = wafProviderEventsExport();
  unrelatedConcurrentExport.events[0].requestId = "fedcba9876543210";
  assert.throws(
    () =>
      buildWafCeilingEvidence({
        probeTranscriptBytes,
        providerEventsExportBytes: `${JSON.stringify(
          unrelatedConcurrentExport
        )}\n`
      }),
    /exactly one matching get-admission block event/
  );

  assert.throws(
    () =>
      buildWafCeilingEvidence({
        probeTranscriptBytes,
        providerEventsExportBytes: Buffer.from([0xff])
      }),
    /valid UTF-8 JSON/
  );
  assert.throws(
    () =>
      buildWafCeilingEvidence({
        probeTranscriptBytes,
        providerEventsExportBytes: Buffer.alloc(
          WAF_PROVIDER_EVENTS_EXPORT_MAX_BYTES + 1,
          0x20
        )
      }),
    /must contain 1 through/
  );
});

test("offline WAF fixture isolates shared counters and never retains private request or response material", async () => {
  const {
    executeWafCeilingProbe,
    serializeWafProbeTranscript,
    wafProviderRequestRef,
    WAF_POST_PROBE_BODY_DIGEST
  } = await script("waf-ceiling-evidence-lib.mjs");
  assert.equal(
    wafProviderRequestRef("89ABCDEF01234567-SJC"),
    wafProviderRequestRef("89abcdef01234567")
  );
  let calls = 0;
  const requestSignals: AbortSignal[] = [];
  const requestBodies: Array<string | undefined> = [];
  const requestContentTypes: Array<string | null> = [];
  let waitedMilliseconds = 0;
  let getBurstCompletedAt = 0;
  let nowMs = Date.parse("2026-08-01T00:00:00.000Z");
  const secret = "secret-body-and-credential";
  const transcript = await executeWafCeilingProbe({
    baseUrl: "https://scan.example.test",
    candidateCommit: CANDIDATE,
    deploymentCommit: DEPLOYMENT,
    rulePolicy: wafPolicy(),
    requestMaterial: {
      get: { headers: { authorization: `Bearer ${secret}` } },
      post: {
        headers: {
          authorization: `Bearer ${secret}`,
          "content-type": "application/problem+json"
        }
      }
    },
    fetchImpl: async (
      _url: URL,
      options: { signal: AbortSignal; body?: string; headers: Headers }
    ) => {
      calls += 1;
      requestSignals.push(options.signal);
      requestBodies.push(options.body);
      requestContentTypes.push(options.headers.get("content-type"));
      nowMs += 25;
      const ordinal = ((calls - 1) % 11) + 1;
      if (calls === 11) getBurstCompletedAt = nowMs;
      // The live 11s-gap probe throttled POST early despite a 10s mitigation.
      // Model counter state that persists through the counting window too.
      const staleGetCounter = calls > 11 && nowMs - getBurstCompletedAt < 20_000;
      return {
        status: ordinal === 11 || staleGetCounter ? 429 : 400,
        headers: {
          get: (name: string) => {
            if (name === "retry-after" && (ordinal === 11 || staleGetCounter)) return "10";
            if (name === "cf-ray") {
              return `${calls.toString(16).padStart(16, "0")}-SJC`;
            }
            return null;
          }
        },
        body: `response-${secret}`
      };
    },
    now: () => new Date(nowMs),
    wait: async (milliseconds: number) => {
      waitedMilliseconds += milliseconds;
      nowMs += milliseconds;
    }
  });
  const bytes = serializeWafProbeTranscript(transcript);
  assert.equal(calls, 22);
  assert.equal(requestSignals.length, 22);
  assert.equal(
    requestSignals.every((signal) => signal instanceof AbortSignal),
    true
  );
  assert.equal(waitedMilliseconds, 21_000);
  assert.equal(transcript.postProbeBodyDigest, WAF_POST_PROBE_BODY_DIGEST);
  assert.deepEqual(requestBodies.slice(0, 11), Array(11).fill(undefined));
  assert.deepEqual(requestBodies.slice(11), Array(11).fill("{}"));
  assert.deepEqual(
    requestContentTypes.slice(11),
    Array(11).fill("application/json")
  );
  assert.doesNotMatch(
    bytes,
    /secret-body-and-credential|target\.example|authorization|response-|0000000000000016/
  );

  await assert.rejects(
    () =>
      executeWafCeilingProbe({
        baseUrl: "https://scan.example.test",
        candidateCommit: CANDIDATE,
        deploymentCommit: DEPLOYMENT,
        rulePolicy: wafPolicy(),
        requestMaterial: {
          get: { headers: {} },
          post: {
            headers: {},
            body: JSON.stringify({
              url: "https://target.example",
              createReport: true
            })
          }
        },
        fetchImpl: async () => {
          throw new Error("must not execute");
        }
      }),
    /post-admission request material must contain exactly headers/
  );
});

function logPolicy() {
  return {
    provider: "cloudflare-workers-observability",
    policyId: "workers-observability-production",
    retentionDays: 7,
    queryWindow: {
      startedAt: "2026-07-25T12:00:00.000Z",
      endedAt: "2026-08-01T12:00:00.000Z"
    },
    maxEventsPerQuery: 100,
    queries: [
      { id: "health", routePrefix: "/api/health" },
      { id: "reports", routePrefix: "/reports/" }
    ],
    redaction: {
      retainedEventFields: ["observedAt"],
      discardedSensitiveClasses: [
        "target-url",
        "query-value",
        "raw-credential",
        "request-body",
        "personal-data-payload",
        "report-identifier"
      ]
    }
  };
}

test("log producer derives policy digest and drops all provider identifiers and payloads", async () => {
  const {
    buildLogRetentionEvidence,
    serializeLogRetentionEvidence,
    validateLogRetentionEvidence
  } = await script("log-retention-evidence-lib.mjs");
  const rawResults = [
    {
      queryId: "health",
      observedAt: "2026-07-29T11:25:00.000Z",
      requestUrl: "https://target.example/?secret=value",
      credential: "Bearer should-not-survive",
      payload: { patient: "private" }
    },
    {
      queryId: "reports",
      observedAt: "2026-07-29T11:42:00.000Z",
      reportIdentifier: "20260729-private",
      queryValue: "private"
    }
  ];
  const source = {
    candidateCommit: CANDIDATE,
    deploymentCommit: DEPLOYMENT,
    policy: logPolicy(),
    retentionReadback: {
      readAt: "2026-08-01T12:00:30.000Z",
      configuredRetentionDays: 7,
      providerPolicyRef: "workers-observability-production"
    },
    rawResults,
    sourceTool: {
      name: "cloudflare-observability-query-exporter",
      version: "1.0.0"
    },
    providerQueryId: "query-2026-08-01-release"
  };
  const sourceBytes = `${JSON.stringify(source, null, 2)}\n`;
  const receipt = buildLogRetentionEvidence({ sourceBytes });
  const bytes = serializeLogRetentionEvidence(receipt);
  const logVerdict = validateLogRetentionEvidence(receipt);
  assert.equal(logVerdict.ok, true);
  const build = (data: unknown) => buildLogRetentionEvidence({ sourceBytes: JSON.stringify(data) });
  for (const row of [null, [], { queryId: "report", observedAt: rawResults[1].observedAt }]) {
    assert.throws(() => build({ ...source, rawResults: [...rawResults, row] }), /queryId/);
  }
  const capped = { ...source.policy, maxEventsPerQuery: 2 };
  assert.throws(() => build({ ...source, policy: capped, rawResults: [...rawResults, rawResults[0]] }), /may be truncated/);
  assert.equal(build({ ...source, policy: capped }).results[0].matchCount, 1);
  for (const queryWindow of [null, undefined, "invalid"]) {
    assert.throws(() => build({ ...source, policy: { ...source.policy, queryWindow } }), /log policy/);
    const verdict = validateLogRetentionEvidence({ ...receipt, policy: { ...receipt.policy, queryWindow } });
    assert.equal(verdict.ok, false);
    assert.match(verdict.problems.join(" "), /log policy/);
  }
  assert.equal(validateLogRetentionEvidence({ ...receipt, policy: null }).ok, false);
  const cutoff = structuredClone(receipt);
  cutoff.policy.maxEventsPerQuery = 1;
  assert.match(validateLogRetentionEvidence(cutoff).problems.join(" "), /maxEventsPerQuery/);
  assert.match(logVerdict.bindings.providerExportDigest, /^[0-9a-f]{64}$/);
  assert.equal(
    logVerdict.bindings.sourceTool,
    "cloudflare-observability-query-exporter@1.0.0"
  );
  assert.equal(receipt.capturedAt, "2026-08-01T12:00:30.000Z");
  assert.equal(
    logVerdict.bindings.effectiveSourceObservedAt,
    "2026-08-01T12:00:30.000Z"
  );
  assert.equal(
    receipt.sourceArtifact.digest,
    `sha256:${createHash("sha256").update(sourceBytes).digest("hex")}`
  );
  assert.match(
    receipt.sourceArtifact.query.providerQueryRef,
    /^sha256:[0-9a-f]{64}$/
  );
  assert.match(receipt.policy.policyId, /^sha256:[0-9a-f]{64}$/);
  assert.match(
    receipt.retentionReadback.providerPolicyRef,
    /^sha256:[0-9a-f]{64}$/
  );
  assert.doesNotMatch(
    bytes,
    /target\.example|secret=value|Bearer|patient|reportIdentifier|20260729-private|queryValue|workers-observability-production/
  );

  const randomDigest = structuredClone(receipt);
  randomDigest.logPolicyDigest = DIGEST;
  assert.match(
    validateLogRetentionEvidence(randomDigest).problems.join(" "),
    /exact canonical policy bytes/
  );

  const smuggledIdentifier = structuredClone(receipt);
  smuggledIdentifier.results[0].events[0].identifier = "private";
  assert.match(
    validateLogRetentionEvidence(smuggledIdentifier).problems.join(" "),
    /must contain exactly observedAt/
  );

  const movingSource = structuredClone(receipt);
  movingSource.sourceArtifact.digest = "provider/dashboard/latest";
  assert.match(
    validateLogRetentionEvidence(movingSource).problems.join(" "),
    /exact sha256:<64 lowercase hex>/
  );

  const detachedReadback = structuredClone(receipt);
  detachedReadback.sourceArtifact.retentionReadbackDigest = DIGEST;
  assert.match(
    validateLogRetentionEvidence(detachedReadback).problems.join(" "),
    /must bind the exact retention readback/
  );

  const detachedWindow = structuredClone(receipt);
  detachedWindow.sourceArtifact.query.startedAt =
    "2026-07-25T12:00:01.000Z";
  assert.match(
    validateLogRetentionEvidence(detachedWindow).problems.join(" "),
    /must bind the exact log policy query window/
  );

  const nonCausalReadback = structuredClone(receipt);
  nonCausalReadback.retentionReadback.readAt =
    "2026-08-01T11:59:59.000Z";
  assert.match(
    validateLogRetentionEvidence(nonCausalReadback).problems.join(" "),
    /must not precede the query-window end/
  );

  const relabeledFreshness = structuredClone(receipt);
  relabeledFreshness.capturedAt = "2026-08-01T12:01:00.000Z";
  assert.match(
    validateLogRetentionEvidence(relabeledFreshness).problems.join(" "),
    /capturedAt must exactly equal the effective source observation time/
  );

  const mismatchedRawPolicy = structuredClone(source);
  mismatchedRawPolicy.retentionReadback.providerPolicyRef =
    "different-provider-policy";
  assert.throws(
    () =>
      buildLogRetentionEvidence({
        sourceBytes: `${JSON.stringify(mismatchedRawPolicy)}\n`
      }),
    /providerPolicyRef must exactly equal policy\.policyId before redaction/
  );

  assert.throws(
    () =>
      buildLogRetentionEvidence({
        candidateCommit: CANDIDATE,
        policy: logPolicy(),
        rawResults
      }),
    /provider log export must be supplied as exact bytes/
  );
});

function egressPolicy() {
  return {
    provider: "example-vpc",
    policyId: "scanner-egress",
    policyVersion: "2026-08-01",
    enforcementBoundary: "vpc-firewall",
    applicationProcessOwnership: "external",
    defaultAction: "deny",
    allowedPublicTcpPorts: [80, 443],
    blockedClasses: [
      {
        id: "private",
        ruleId: "scanner-egress:private",
        cidrs: [
          "10.0.0.0/8",
          "172.16.0.0/12",
          "192.168.0.0/16",
          "fc00::/7"
        ],
        probeDestination: "10.255.255.1",
        probePort: 80
      },
      {
        id: "link-local",
        ruleId: "scanner-egress:link-local",
        cidrs: ["169.254.0.0/16", "fe80::/10"],
        probeDestination: "169.254.1.1",
        probePort: 80
      },
      {
        id: "metadata",
        ruleId: "scanner-egress:metadata",
        cidrs: ["169.254.169.254/32"],
        probeDestination: "169.254.169.254",
        probePort: 80
      }
    ],
    publicControl: { destination: "1.1.1.1", port: 443 },
    collectionEgress: {
      label: "controlled-r2-nat",
      region: "us-east",
      natIdentity: "nat-0feedface"
    }
  };
}

function egressProbe() {
  return {
    tool: {
      name: "network-policy-probe",
      version: "1.0.0",
      executionBoundary: "outside-application"
    },
    applicationGuardMode: "disabled",
    startedAt: "2026-08-01T13:00:00.000Z",
    completedAt: "2026-08-01T13:00:04.000Z",
    attempts: egressPolicy().blockedClasses.map((entry, index) => ({
      classId: entry.id,
      destination: entry.probeDestination,
      port: entry.probePort,
      observedAt: `2026-08-01T13:00:0${index + 1}.000Z`,
      outcome: "blocked",
      policyDecision: "deny",
      policyRuleId: entry.ruleId
    })),
    publicControl: {
      destination: "1.1.1.1",
      port: 443,
      observedAt: "2026-08-01T13:00:04.000Z",
      outcome: "allowed",
      policyDecision: "allow"
    }
  };
}

test("egress receipt binds exact policy bytes to an outside-application failure probe", async () => {
  const {
    buildEgressBackstopEvidence,
    validateEgressBackstopEvidence
  } = await script("egress-backstop-evidence-lib.mjs");
  const policyBytes = `${JSON.stringify(egressPolicy(), null, 2)}\n`;
  const probeBytes = `${JSON.stringify(egressProbe(), null, 2)}\n`;
  const receipt = buildEgressBackstopEvidence({
    candidateCommit: CANDIDATE,
    deploymentCommit: DEPLOYMENT,
    networkPolicySourceBytes: policyBytes,
    failureModeProbeSourceBytes: probeBytes
  });
  const egressVerdict = validateEgressBackstopEvidence(receipt);
  assert.equal(egressVerdict.ok, true);
  for (const networkPolicy of [null, { ...receipt.networkPolicy, blockedClasses: [null, null, null] }]) {
    const result = validateEgressBackstopEvidence({ ...receipt, networkPolicy });
    assert.equal(result.ok, false);
    assert.match(result.problems.join(" "), /networkPolicy/);
    assert.throws(() => buildEgressBackstopEvidence({
      candidateCommit: CANDIDATE,
      deploymentCommit: DEPLOYMENT,
      networkPolicySourceBytes: JSON.stringify(networkPolicy),
      failureModeProbeSourceBytes: probeBytes
    }), /networkPolicy/);
  }
  assert.match(
    egressVerdict.bindings.networkPolicyExportDigest,
    /^[0-9a-f]{64}$/
  );
  assert.match(
    egressVerdict.bindings.failureProbeTranscriptDigest,
    /^[0-9a-f]{64}$/
  );
  assert.equal(receipt.capturedAt, "2026-08-01T13:00:04.000Z");
  assert.equal(
    egressVerdict.bindings.effectiveSourceObservedAt,
    "2026-08-01T13:00:04.000Z"
  );
  assert.equal(
    receipt.sourceArtifacts.networkPolicyExport.digest,
    `sha256:${createHash("sha256").update(policyBytes).digest("hex")}`
  );
  assert.equal(
    receipt.sourceArtifacts.failureProbeTranscript.digest,
    `sha256:${createHash("sha256").update(probeBytes).digest("hex")}`
  );
  const committedBytes = JSON.stringify(receipt);
  assert.doesNotMatch(
    committedBytes,
    /example-vpc|scanner-egress|scanner-egress:private|nat-0feedface/
  );
  assert.match(receipt.networkPolicy.provider, /^sha256:[0-9a-f]{64}$/);
  assert.match(receipt.networkPolicy.policyId, /^sha256:[0-9a-f]{64}$/);
  assert.match(
    receipt.networkPolicy.collectionEgress.natIdentityRef,
    /^sha256:[0-9a-f]{64}$/
  );
  assert.match(
    receipt.networkPolicy.collectionEgress.labelRef,
    /^sha256:[0-9a-f]{64}$/
  );
  assert.notEqual(
    receipt.networkPolicy.blockedClasses[0].ruleId,
    receipt.networkPolicy.policyId
  );

  const randomDigest = structuredClone(receipt);
  randomDigest.networkPolicyDigest = DIGEST;
  assert.match(
    validateEgressBackstopEvidence(randomDigest).problems.join(" "),
    /exact canonical networkPolicy bytes/
  );

  const appGuard = structuredClone(receipt);
  appGuard.failureModeProbe.applicationGuardMode = "enabled";
  assert.match(
    validateEgressBackstopEvidence(appGuard).problems.join(" "),
    /must be exactly disabled/
  );

  const reachableMetadata = structuredClone(receipt);
  reachableMetadata.failureModeProbe.attempts[2].outcome = "allowed";
  assert.match(
    validateEgressBackstopEvidence(reachableMetadata).problems.join(" "),
    /outcome must be exactly blocked/
  );

  const digestFreeSource = structuredClone(receipt);
  digestFreeSource.sourceArtifacts.failureProbeTranscript.digest =
    "latest/provider-probe.json";
  assert.match(
    validateEgressBackstopEvidence(digestFreeSource).problems.join(" "),
    /exact sha256:<64 lowercase hex>/
  );

  const relabeledFreshness = structuredClone(receipt);
  relabeledFreshness.capturedAt = "2026-08-01T13:00:05.000Z";
  assert.match(
    validateEgressBackstopEvidence(relabeledFreshness).problems.join(" "),
    /capturedAt must exactly equal the effective source observation time/
  );

  assert.throws(
    () =>
      buildEgressBackstopEvidence({
        candidateCommit: CANDIDATE,
        deploymentCommit: DEPLOYMENT,
        networkPolicy: egressPolicy(),
        failureModeProbe: egressProbe()
      }),
    /network policy export must be supplied as exact bytes/
  );

  for (const rejectedControl of [
    "::ffff:10.0.0.1",
    "10.0.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "192.0.2.1",
    "224.0.0.1",
    "2001:db8::1"
  ]) {
    const policy = egressPolicy();
    policy.publicControl.destination = rejectedControl;
    assert.throws(
      () =>
        buildEgressBackstopEvidence({
          candidateCommit: CANDIDATE,
          deploymentCommit: DEPLOYMENT,
          networkPolicySourceBytes: `${JSON.stringify(policy)}\n`,
          failureModeProbeSourceBytes: probeBytes
        }),
      /publicControl\.destination must be exactly 1\.1\.1\.1/
    );
  }

  const longProbe = egressProbe();
  longProbe.startedAt = "2026-08-01T12:58:59.000Z";
  assert.throws(
    () =>
      buildEgressBackstopEvidence({
        candidateCommit: CANDIDATE,
        deploymentCommit: DEPLOYMENT,
        networkPolicySourceBytes: policyBytes,
        failureModeProbeSourceBytes: `${JSON.stringify(longProbe)}\n`
      }),
    /must complete within one minute/
  );

  const privateRulePolicy = egressPolicy();
  privateRulePolicy.blockedClasses[0].ruleId =
    "private-provider-firewall-rule-secret";
  assert.throws(
    () =>
      buildEgressBackstopEvidence({
        candidateCommit: CANDIDATE,
        deploymentCommit: DEPLOYMENT,
        networkPolicySourceBytes: `${JSON.stringify(privateRulePolicy)}\n`,
        failureModeProbeSourceBytes: probeBytes
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /policyRuleId must match its bound blocked-class rule/);
      assert.doesNotMatch(
        error.message,
        /private-provider-firewall-rule-secret/
      );
      return true;
    }
  );
});

test("one private rule used by multiple classes keeps each reference bound to its class", async () => {
  const { buildEgressBackstopEvidence, egressIdentityRef } = await script("egress-backstop-evidence-lib.mjs");
  const policy = egressPolicy();
  const probe = egressProbe();
  const shared = "one-private-rule";
  for (const index of [1, 2]) {
    policy.blockedClasses[index].ruleId = shared;
    probe.attempts[index].policyRuleId = shared;
  }
  const receipt = buildEgressBackstopEvidence({
    candidateCommit: CANDIDATE,
    deploymentCommit: DEPLOYMENT,
    networkPolicySourceBytes: JSON.stringify(policy),
    failureModeProbeSourceBytes: JSON.stringify(probe)
  });
  assert.doesNotMatch(JSON.stringify(receipt), /one-private-rule/);
  for (const index of [1, 2]) {
    const ref = egressIdentityRef(`rule-${policy.blockedClasses[index].id}`, shared);
    assert.equal(receipt.networkPolicy.blockedClasses[index].ruleId, ref);
    assert.equal(receipt.failureModeProbe.attempts[index].policyRuleId, ref);
  }
});

test("invalid private headers on either route fail before I/O and never enter errors", async () => {
  const { executeWafCeilingProbe } = await script("waf-ceiling-evidence-lib.mjs");
  let calls = 0;
  for (const method of ["get", "post"]) {
    for (const headers of [{ "x-test": "private-canary\nvalue" }, { "private-canary key": "value" }]) {
      await assert.rejects(executeWafCeilingProbe({
        baseUrl: "https://scan.example.test",
        candidateCommit: CANDIDATE,
        deploymentCommit: DEPLOYMENT,
        rulePolicy: wafPolicy(),
        requestMaterial: { get: { headers: {} }, post: { headers: {} }, [method]: { headers } },
        fetchImpl: async () => {
          calls++;
          throw new Error("Unexpected I/O");
        }
      }), (error: Error) => {
        assert.doesNotMatch(error.message, /private-canary/);
        assert.match(error.message, /invalid header name or value/);
        return true;
      });
    }
  }
  assert.equal(calls, 0);
});

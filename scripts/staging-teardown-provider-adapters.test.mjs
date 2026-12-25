import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createCloudflareStagingTeardownAdapter,
  createCompositeStagingTeardownProviderAdapter,
  createGithubStagingTeardownAdapter,
  encodeCloudflareR2ObjectKeyPath,
  parseStagingTeardownTargetManifest,
  stagingTeardownTargetManifestTemplate,
  STAGING_TEARDOWN_COMPOSITE_ADAPTER_KIND,
  STAGING_TEARDOWN_PROVIDER_AUTHORITY_BUDGET_PROOF,
  STAGING_TEARDOWN_PROVIDER_REQUEST_BUDGET_PROOF,
  STAGING_TEARDOWN_PROVIDER_WORST_CASE_MILLISECONDS,
  STAGING_TEARDOWN_WORKFLOW_NON_PROVIDER_RESERVE_MILLISECONDS,
  STAGING_TEARDOWN_REMOVAL_ORDER,
  STAGING_TEARDOWN_TARGET_MANIFEST_KIND,
  StagingTeardownSizeError,
  validateStagingTeardownTargetManifest
} from "./staging-teardown-provider-adapters.mjs";
import { runStagingTeardown } from "./staging-teardown-provider-adapter.mjs";
import { captureHostedStagingTeardownEvidence } from "./staging-teardown-hosted-capture-lib.mjs";
import {
  buildStagingTeardownEvidence,
  STAGING_RESOURCE_CONTRACT
} from "./staging-teardown-evidence-lib.mjs";
import { serializeCanonicalEvidence, sha256Bytes } from "./operator-evidence-common.mjs";
import {
  STAGING_TEARDOWN_GITHUB_APP_TOKEN_MINIMUM_LIFETIME_MS,
  STAGING_TEARDOWN_GITHUB_APP_TOKEN_REFRESH_MAX_COUNT,
  STAGING_TEARDOWN_GITHUB_APP_TOKEN_REFRESH_SKEW_MS
} from "./staging-teardown-github-app-token.mjs";
import { STAGING_TEARDOWN_PROVIDER_REQUEST_TIMEOUT_MS } from "./staging-teardown-provider-http.mjs";
import { readResponseJsonWithinLimit } from "./http-response.mjs";
import {
  captureStagingTeardownTargetManifest,
  STAGING_TEARDOWN_TARGET_CAPTURE_MAX_PROVIDER_MILLISECONDS,
  STAGING_TEARDOWN_TARGET_CAPTURE_REQUEST_LIMITS
} from "./staging-teardown-target-capture-lib.mjs";
import {
  compareStagingTeardownCodeUnits,
  normalizeStagingTeardownWorkerBindings,
  normalizeStagingTeardownWorkerScriptSettings,
  projectStagingTeardownCertificatePack,
  projectStagingTeardownR2Object,
  stagingTeardownProjectionSha256
} from "./staging-teardown-target-projections.mjs";

const COMMIT = "c".repeat(40);
const ACCOUNT = "a".repeat(32);
const ZONE = "b".repeat(32);
const R2_OPERATOR_TOKEN_ID = "f".repeat(32);
const R2_STORAGE_WRITE_PERMISSION_GROUP_ID = "1".repeat(32);
const R2_BUCKET_ITEM_WRITE_PERMISSION_GROUP_ID =
  "2efd5506f9c8494dacb1fa10a3e7d5b6";
const R2_DATA_CATALOG_WRITE_PERMISSION_GROUP_ID =
  "d229766a2f7f4d299f20eaa8c9b1fde9";
const SESSION_ID = "6f1d9c2a-7b3e-4d5f-8a1b-2c3d4e5f6a7b";
const FIXTURE_RESPONSE_MAX_BYTES = 1024 * 1024;
const TOKENS = Object.freeze({
  compute: "compute_" + "c".repeat(32),
  dns: "dns_" + "d".repeat(32),
  r2: "r2_" + "r".repeat(32),
  admin: "admin_" + "a".repeat(32),
  deployHooks: "deploy_hooks_" + "h".repeat(32),
  observation: "observation_" + "o".repeat(32),
  github: "github_" + "g".repeat(32)
});

async function fixtureResponseJson(response) {
  return readResponseJsonWithinLimit(response, {
    maxBytes: FIXTURE_RESPONSE_MAX_BYTES,
    label: "staging teardown fixture response"
  });
}

function policy(bucket, suffix) {
  return [{
    effect: "allow",
    permission_groups: [{
      id: R2_BUCKET_ITEM_WRITE_PERMISSION_GROUP_ID,
      name: "Workers R2 Storage Bucket Item Write",
      meta: { key: "fixture", value: suffix }
    }],
    resources: { [`com.cloudflare.edge.r2.bucket.${ACCOUNT}_default_${bucket}`]: "*" }
  }];
}

function r2WriterPermissionGroups() {
  return [
    {
      id: R2_STORAGE_WRITE_PERMISSION_GROUP_ID,
      category: "developer_platform",
      name: "Workers R2 Storage Write",
      scopes: ["com.cloudflare.api.account"]
    },
    {
      id: R2_BUCKET_ITEM_WRITE_PERMISSION_GROUP_ID,
      category: "developer_platform",
      name: "Workers R2 Storage Bucket Item Write",
      scopes: ["com.cloudflare.edge.r2.bucket"]
    },
    {
      id: R2_DATA_CATALOG_WRITE_PERMISSION_GROUP_ID,
      category: "developer_platform",
      name: "Workers R2 Data Catalog Write",
      scopes: ["com.cloudflare.api.account"]
    }
  ];
}

function credential(logicalName, bucket, tokenId, suffix) {
  const expectedPolicies = policy(bucket, suffix);
  return {
    logicalName,
    expectedPresent: true,
    tokenId,
    tokenName: logicalName,
    allowedBucketName: bucket,
    expectedPolicies,
    expectedPolicySha256: sha256Bytes(serializeCanonicalEvidence(expectedPolicies))
  };
}

function certificatePackFixture({
  id,
  hostname,
  certificateId,
  status = "active",
  certificates = certificateId === null
    ? []
    : [{ id: certificateId, hosts: [hostname], status: "active" }]
}) {
  return {
    id,
    type: "advanced",
    hosts: [hostname],
    certificates: structuredClone(certificates),
    status
  };
}

function certificatePackSha256(value) {
  return stagingTeardownProjectionSha256(projectStagingTeardownCertificatePack(
    value,
    "fixture certificate pack"
  ));
}

function stagingLifecycleRules() {
  return [{
    id: "durable-replay-staging-cleanup",
    conditions: { prefix: "" },
    enabled: true,
    abortMultipartUploadsTransition: {
      condition: { maxAge: 86_400, type: "Age" }
    },
    deleteObjectsTransition: {
      condition: { maxAge: 86_400, type: "Age" }
    },
    storageClassTransitions: []
  }];
}

function stagingObject(key, index) {
  return {
    key,
    etag: `etag-${index}`,
    size: 100 + index,
    lastModified: "2026-08-01T00:00:00.000Z",
    ssec: false,
    storageClass: "Standard",
    customMetadata: {},
    httpMetadata: {}
  };
}

function providerObject(object) {
  return {
    key: object.key,
    etag: object.etag,
    size: object.size,
    last_modified: object.lastModified,
    ssec: object.ssec,
    storage_class: object.storageClass,
    custom_metadata: structuredClone(object.customMetadata),
    http_metadata: structuredClone(object.httpMetadata)
  };
}

function stagingDnsRecord({ id, name, content, minute, type = "CNAME" }) {
  return {
    id,
    type,
    name,
    content,
    proxied: true,
    ttl: 1,
    priority: null,
    comment: "staging teardown exact target",
    commentModifiedOn: `2026-08-01T00:${minute}:00.000Z`,
    data: null,
    meta: {
      auto_added: false,
      managed_by_apps: false,
      managed_by_argo_tunnel: false
    },
    proxiable: true,
    tags: ["durable-replay-staging"],
    settings: {},
    tagsModifiedOn: `2026-08-01T00:${minute}:00.000Z`,
    createdOn: `2026-08-01T00:${minute}:00.000Z`,
    modifiedOn: `2026-08-01T00:${minute}:00.000Z`,
    zoneId: ZONE,
    zoneName: "sitebehavior.org"
  };
}

function providerDnsRecord(record) {
  return {
    id: record.id,
    type: record.type,
    name: record.name,
    content: record.content,
    proxied: record.proxied,
    ttl: record.ttl,
    priority: record.priority,
    comment: record.comment,
    comment_modified_on: record.commentModifiedOn,
    ...(record.data === null ? {} : { data: structuredClone(record.data) }),
    meta: structuredClone(record.meta),
    proxiable: record.proxiable,
    tags: [...record.tags],
    settings: structuredClone(record.settings),
    tags_modified_on: record.tagsModifiedOn,
    created_on: record.createdOn,
    modified_on: record.modifiedOn,
    zone_id: record.zoneId,
    zone_name: record.zoneName
  };
}

function normalizedInactiveContainerDurableObjects(entries) {
  return entries.map((entry) => ({
    assignedAt: entry.assigned_at,
    id: entry.id,
    name: entry.name ?? null
  })).sort((left, right) => compareStagingTeardownCodeUnits(left.id, right.id));
}

function containerRolloutFixture({ id, applicationId, index }) {
  const timestamp = `2026-08-01T00:${String(index % 60).padStart(2, "0")}:40.000Z`;
  return {
    description: `Completed staging rollout ${index}`,
    id,
    created_at: timestamp,
    last_updated_at: timestamp,
    kind: "full_auto",
    strategy: "rolling",
    current_version: 1,
    target_version: 1,
    current_configuration: { image: `reviewed-current-${applicationId}` },
    target_configuration: { image: `reviewed-target-${applicationId}` },
    status: "completed",
    health: {
      instances: { active: 0, healthy: 0, failed: 0, starting: 0, scheduling: 0 }
    },
    steps: [{
      id: 1,
      step_size: { percentage: 100 },
      description: "Complete the reviewed rollout",
      status: "completed",
      started_at: timestamp,
      completed_at: timestamp
    }],
    progress: { total_steps: 1, current_step: 1, updated_instances: 0, total_instances: 0 }
  };
}

function containerFixtureFacts({ applicationId, applicationName, namespaceId, index }) {
  const resolvedImageDigest = `sha256:${String(index + 3).repeat(64)}`;
  const application = {
    id: applicationId,
    name: applicationName,
    created_at: `2026-08-01T00:0${index}:00.000Z`,
    account_id: ACCOUNT,
    version: 1,
    configuration: {
      image: `registry.cloudflare.com/${ACCOUNT}/${applicationName}@${resolvedImageDigest}`,
      instance_type: "lite",
      observability: { logs: { enabled: false } }
    },
    max_instances: 1,
    instances: 0,
    constraints: { tier: 1 },
    affinities: {},
    scheduling_policy: "default",
    rollout_active_grace_period: 0,
    durable_objects: { namespace_id: namespaceId }
  };
  const deployments = [{
    id: `container-deployment-${index}`,
    created_at: `2026-08-01T00:0${index}:30.000Z`,
    account_id: ACCOUNT,
    version: 0,
    type: "default",
    image: application.configuration.image,
    location: { name: "staging-west", enabled: true, region: "us-west" },
    placements_ref: `/deployments/container-deployment-${index}/placements`,
    vcpu: 0.25,
    memory: "256 MiB",
    memory_mib: 256,
    node_group: "cloudchamber",
    network: { mode: "private" },
    app_id: applicationId,
    app_version: 1
  }];
  const rollouts = [containerRolloutFixture({
    id: `container-rollout-${index}`,
    applicationId,
    index
  })];
  const inactiveDurableObjects = [{
    id: `container-durable-object-${index}`,
    assigned_at: `2026-08-01T00:0${index}:50.000Z`,
    name: `completed-replay-${index}`
  }];
  return {
    resolvedImageDigest,
    application,
    deployments,
    rollouts,
    inactiveDurableObjects,
    applicationSha256: sha256Bytes(serializeCanonicalEvidence({ ...application, jobs: false })),
    deploymentsSha256: sha256Bytes(serializeCanonicalEvidence(deployments)),
    rolloutsSha256: sha256Bytes(serializeCanonicalEvidence(rollouts)),
    inactiveDurableObjectsSha256: sha256Bytes(
      serializeCanonicalEvidence(normalizedInactiveContainerDurableObjects(inactiveDurableObjects))
    )
  };
}

function fixtureWorkerBindings(worker, index) {
  return [
    {
      type: "durable_object_namespace",
      name: worker.durableObjectBindingName,
      class_name: worker.durableObjectClassName,
      namespace_id: worker.durableObjectNamespaceId,
      script_name: worker.scriptName
    },
    ...(index === 0
      ? [
          {
            type: "plain_text",
            name: "SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULTS",
            text: "1"
          },
          {
            type: "secret_text",
            name: "SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULT_TOKEN"
          }
        ]
      : []),
    { type: "plain_text", name: "SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT", text: COMMIT }
  ];
}

function fixtureWorkerVersionSettings(worker, index) {
  return {
    bindings: fixtureWorkerBindings(worker, index),
    cache_options: { enabled: false, cross_version_cache: false },
    compatibility_date: "2025-04-01",
    compatibility_flags: ["nodejs_compat"],
    limits: { cpu_ms: 30_000, subrequests: 50 },
    placement: { mode: "smart" },
    usage_model: "standard"
  };
}

function fixtureWorkerScriptSettings(index) {
  return {
    logpush: false,
    observability: { enabled: false },
    tags: [`durable-replay-staging-${index}`],
    tail_consumers: []
  };
}

function fixtureWorkerVersions(worker, index) {
  const latestEtag = (index === 0 ? "e" : "f").repeat(64);
  const priorEtag = (index === 0 ? "8" : "9").repeat(64);
  return [
    {
      id: `version-${index}-2`,
      number: 2,
      metadata: {
        created_on: `2026-08-01T00:0${index}:00.000Z`,
        modified_on: `2026-08-01T00:0${index}:00.000Z`,
        source: "wrangler"
      },
      resources: {
        bindings: fixtureWorkerBindings(worker, index),
        script: {
          etag: latestEtag,
          handlers: ["fetch"],
          last_deployed_from: "wrangler",
          named_handlers: [{ name: "ScannerContainer", handlers: [] }]
        },
        script_runtime: {
          compatibility_date: "2025-04-01",
          compatibility_flags: ["nodejs_compat"],
          placement: { mode: "smart" },
          usage_model: "standard"
        }
      }
    },
    {
      id: `version-${index}-1`,
      number: 1,
      metadata: {
        created_on: `2026-07-31T00:0${index}:00.000Z`,
        modified_on: `2026-07-31T00:0${index}:00.000Z`,
        source: "wrangler"
      },
      resources: {
        bindings: fixtureWorkerBindings(worker, index),
        script: {
          etag: priorEtag,
          handlers: ["fetch"],
          last_deployed_from: "wrangler",
          named_handlers: [{ name: "ScannerContainer", handlers: [] }]
        },
        script_runtime: {
          compatibility_date: "2025-04-01",
          compatibility_flags: ["nodejs_compat"],
          placement: { mode: "smart" },
          usage_model: "standard"
        }
      }
    }
  ];
}

function fixtureWorkerDeployments(index) {
  return {
    deployments: [{
      id: `deployment-${index}`,
      created_on: `2026-08-01T00:0${index}:30.000Z`,
      source: "wrangler",
      strategy: "percentage",
      versions: [
        { version_id: `version-${index}-2`, percentage: 75 },
        { version_id: `version-${index}-1`, percentage: 25 }
      ],
      annotations: { "workers/triggered_by": "wrangler" }
    }]
  };
}

function fixtureNormalizedBindings(bindings) {
  return structuredClone(bindings).map((binding) =>
    binding.type === "secret_text" || binding.type === "secret_key"
      ? { name: binding.name, type: binding.type }
      : binding
  ).sort((left, right) => compareStagingTeardownCodeUnits(
    serializeCanonicalEvidence(left),
    serializeCanonicalEvidence(right)
  ));
}

function fixtureNormalizedVersionSettings(worker, index) {
  const settings = fixtureWorkerVersionSettings(worker, index);
  return {
    ...settings,
    bindings: fixtureNormalizedBindings(settings.bindings)
  };
}

function fixtureNormalizedVersionResources(resources) {
  return {
    ...structuredClone(resources),
    bindings: fixtureNormalizedBindings(resources.bindings ?? [])
  };
}

function fixtureWorkerProjection(worker, index) {
  const versions = fixtureWorkerVersions(worker, index);
  return {
    createdOn: `2026-07-31T00:0${index}:00.000Z`,
    modifiedOn: `2026-08-01T00:0${index}:00.000Z`,
    latestScriptEtag: (index === 0 ? "a" : "b").repeat(32),
    versionSettingsSha256: sha256Bytes(serializeCanonicalEvidence(
      fixtureNormalizedVersionSettings(worker, index)
    )),
    scriptSettingsSha256: sha256Bytes(serializeCanonicalEvidence(
      fixtureWorkerScriptSettings(index)
    )),
    deploymentsSha256: sha256Bytes(serializeCanonicalEvidence(
      fixtureWorkerDeployments(index)
    )),
    stoppedBuildsSha256: sha256Bytes(serializeCanonicalEvidence([])),
    versionState: versions.map((version) => ({
      id: version.id,
      number: version.number,
      metadataSha256: sha256Bytes(serializeCanonicalEvidence(version.metadata)),
      resourcesSha256: sha256Bytes(serializeCanonicalEvidence(
        fixtureNormalizedVersionResources(version.resources)
      )),
      scriptEtag: version.resources.script.etag
    })),
    secretNames: index === 0
      ? ["SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULT_TOKEN"]
      : []
  };
}

function markWorkerTargetAbsent(worker) {
  worker.expectedPresent = false;
  worker.workerId = null;
  worker.durableObjectNamespaceId = null;
  worker.createdOn = null;
  worker.modifiedOn = null;
  worker.latestScriptEtag = null;
  worker.versionSettingsSha256 = null;
  worker.scriptSettingsSha256 = null;
  worker.deploymentsSha256 = null;
  worker.stoppedBuildsSha256 = null;
  worker.versionState = [];
  worker.secretNames = [];
}

function targetManifest() {
  const workers = [
    {
      logicalName: "site-behavior-lab-scanner-staging",
      scriptName: "site-behavior-lab-scanner-staging",
      workerId: "worker-scanner-id",
      expectedPresent: true,
      durableObjectBindingName: "SCANNER",
      durableObjectClassName: "ScannerContainer",
      durableObjectNamespaceId: "do-scanner",
      containerApplicationName: "site-behavior-lab-scanner-staging-container"
    },
    {
      logicalName: "site-behavior-lab-watch-staging",
      scriptName: "site-behavior-lab-watch-staging",
      workerId: "worker-watch-id",
      expectedPresent: true,
      durableObjectBindingName: "SCANNER",
      durableObjectClassName: "ScannerContainer",
      durableObjectNamespaceId: "do-watch",
      containerApplicationName: "site-behavior-lab-watch-staging-container"
    }
  ];
  workers.forEach((worker, index) => Object.assign(
    worker,
    fixtureWorkerProjection(worker, index)
  ));
  return {
    schemaVersion: 2,
    artifactKind: STAGING_TEARDOWN_TARGET_MANIFEST_KIND,
    stagingSourceCommit: COMMIT,
    cloudflare: {
      accountId: ACCOUNT,
      zoneId: ZONE,
      workers,
      dns: [
        {
          logicalName: "scan-staging.sitebehavior.org",
          hostname: "scan-staging.sitebehavior.org",
          workerName: "site-behavior-lab-scanner-staging",
          expectedPresent: true,
          workerRoute: {
            id: "3".repeat(32),
            pattern: "scan-staging.sitebehavior.org/*",
            script: "site-behavior-lab-scanner-staging"
          },
          workerDomainExpectedPresent: false,
          workerDomainId: null,
          workerDomainCertId: null,
          dnsRecords: [stagingDnsRecord({
            id: "dns-scanner",
            name: "scan-staging.sitebehavior.org",
            type: "AAAA",
            content: "100::",
            minute: "00"
          })],
          certificatePackId: null,
          certificateHosts: [],
          certificatePack: null,
          certificatePackSha256: null
        },
        {
          logicalName: "scan-watch-staging.sitebehavior.org",
          hostname: "scan-watch-staging.sitebehavior.org",
          workerName: "site-behavior-lab-watch-staging",
          expectedPresent: true,
          workerDomainExpectedPresent: true,
          workerDomainId: "domain-watch",
          workerDomainCertId: "domain-cert-watch",
          dnsRecords: [stagingDnsRecord({
            id: "dns-watch",
            name: "scan-watch-staging.sitebehavior.org",
            content: "site-behavior-lab-watch-staging.workers.dev",
            minute: "01"
          })],
          certificatePackId: "cert-pack-watch",
          certificateHosts: ["scan-watch-staging.sitebehavior.org"],
          certificatePack: projectStagingTeardownCertificatePack(certificatePackFixture({
            id: "cert-pack-watch",
            hostname: "scan-watch-staging.sitebehavior.org",
            certificateId: "domain-cert-watch"
          }), "watch fixture certificate pack"),
          certificatePackSha256: certificatePackSha256(certificatePackFixture({
            id: "cert-pack-watch",
            hostname: "scan-watch-staging.sitebehavior.org",
            certificateId: "domain-cert-watch"
          }))
        }
      ],
      containers: [
        (() => {
          const fixture = containerFixtureFacts({
            applicationId: "container-scanner",
            applicationName: "site-behavior-lab-scanner-staging-container",
            namespaceId: "do-scanner",
            index: 0
          });
          return {
          logicalName: "site-behavior-lab-scanner-staging-container",
          applicationName: "site-behavior-lab-scanner-staging-container",
          applicationId: "container-scanner",
          workerName: "site-behavior-lab-scanner-staging",
          durableObjectNamespaceId: "do-scanner",
          expectedPresent: true,
          resolvedImageDigest: fixture.resolvedImageDigest,
          applicationSha256: fixture.applicationSha256,
          deploymentsSha256: fixture.deploymentsSha256,
          rolloutsSha256: fixture.rolloutsSha256,
          inactiveDurableObjectsSha256: fixture.inactiveDurableObjectsSha256
          };
        })(),
        (() => {
          const fixture = containerFixtureFacts({
            applicationId: "container-watch",
            applicationName: "site-behavior-lab-watch-staging-container",
            namespaceId: "do-watch",
            index: 1
          });
          return {
          logicalName: "site-behavior-lab-watch-staging-container",
          applicationName: "site-behavior-lab-watch-staging-container",
          applicationId: "container-watch",
          workerName: "site-behavior-lab-watch-staging",
          durableObjectNamespaceId: "do-watch",
          expectedPresent: true,
          resolvedImageDigest: fixture.resolvedImageDigest,
          applicationSha256: fixture.applicationSha256,
          deploymentsSha256: fixture.deploymentsSha256,
          rolloutsSha256: fixture.rolloutsSha256,
          inactiveDurableObjectsSha256: fixture.inactiveDurableObjectsSha256
          };
        })()
      ],
      buckets: [
        {
          logicalName: "site-behavior-lab-reports-staging",
          bucketName: "site-behavior-lab-reports-staging",
          expectedPresent: true,
          expectedCreationDate: "2026-08-01T00:00:00.000Z",
          expectedJurisdiction: "default",
          expectedLocation: "enam",
          expectedStorageClass: "Standard",
          expectedLifecycleRules: stagingLifecycleRules(),
          managedDomainBucketId: "reports-staging-bucket-id",
          managedDomainDomain: "reports-staging.r2.dev",
          objects: [
            stagingObject("reports/a b%.json", 1),
            stagingObject("reports/資料?#.json", 2)
          ].sort((left, right) => compareStagingTeardownCodeUnits(left.key, right.key))
        },
        {
          logicalName: "site-behavior-lab-reports-watch-staging",
          bucketName: "site-behavior-lab-reports-watch-staging",
          expectedPresent: true,
          expectedCreationDate: "2026-08-01T00:01:00.000Z",
          expectedJurisdiction: "default",
          expectedLocation: "enam",
          expectedStorageClass: "Standard",
          expectedLifecycleRules: stagingLifecycleRules(),
          managedDomainBucketId: "reports-watch-staging-bucket-id",
          managedDomainDomain: "reports-watch-staging.r2.dev",
          objects: [stagingObject("reports/%2e%2e/literal?#", 3)]
        }
      ],
      credentialSets: [
        credential(
          "durable-replay-staging-only-authority",
          "site-behavior-lab-reports-staging",
          "1".repeat(32),
          "scanner"
        ),
        credential(
          "encrypted-watch-staging-only-authority",
          "site-behavior-lab-reports-watch-staging",
          "2".repeat(32),
          "watch"
        )
      ],
      faultHook: {
        logicalName: "durable-replay-staging-fault-hook",
        workerName: "site-behavior-lab-scanner-staging",
        expectedPresent: true,
        activationBindingName: "SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULTS",
        secretBindingName: "SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULT_TOKEN"
      }
    },
    github: {
      repository: "iAnonymous3000/site-behavior-lab",
      runner: {
        logicalName: "durable-replay-staging-runner-registration",
        expectedPresent: true,
        id: 42,
        name: "site-behavior-lab-durable-replay-staging",
        labels: ["Linux", "X64", "durable-replay-staging", "self-hosted"]
      }
    }
  };
}

function exactCredentials() {
  return {
    cloudflareComputeToken: TOKENS.compute,
    cloudflareDnsToken: TOKENS.dns,
    cloudflareR2Token: TOKENS.r2,
    cloudflareTokenAdminToken: TOKENS.admin,
    cloudflareDeployHooksToken: TOKENS.deployHooks,
    cloudflareObservationToken: TOKENS.observation,
    githubRunnerAdminTokenProvider: async () => TOKENS.github
  };
}

function exactCaptureCredentials() {
  return {
    cloudflareComputeReadToken: TOKENS.compute,
    cloudflareDnsReadToken: TOKENS.dns,
    cloudflareR2ReadToken: TOKENS.r2,
    cloudflareTokenReadToken: TOKENS.admin,
    cloudflareObservationReadToken: TOKENS.observation,
    githubRunnerReadToken: TOKENS.github
  };
}

async function captureFixtureTarget(target = targetManifest(), provider = fixtureProvider(target)) {
  const rawNames = [];
  const captured = await captureStagingTeardownTargetManifest({
    stagingSourceCommit: COMMIT,
    accountId: ACCOUNT,
    zoneId: ZONE,
    credentials: exactCaptureCredentials(),
    fetchImpl: provider.captureFetch,
    persistRaw: async (name, bytes) => {
      assert.ok(bytes instanceof Uint8Array && bytes.byteLength >= 1);
      rawNames.push(name);
    },
    cloudflareApiBaseUrl: "https://api.cloudflare.test",
    githubApiBaseUrl: "https://api.github.test"
  });
  return { captured, provider, rawNames };
}

test("GET-only capture reproduces the exact canonical target across every paginated provider surface", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  provider.state.additionalAccountTokens.push({
    id: "e".repeat(32),
    name: "Unrelated Capture Token With Spaces",
    policies: [],
    status: "active"
  });
  provider.state.durableObjects.set("unrelated-namespace", {
    id: "unrelated-namespace",
    script: "unrelated-worker",
    class: "Unrelated$UnicodeClass"
  });
  const { captured, rawNames } = await captureFixtureTarget(target, provider);
  assert.deepEqual(captured.manifest, target);
  assert.ok(rawNames.length > 30);
  rawNames.forEach((name, index) => {
    assert.match(name, new RegExp(`^${String(index + 1).padStart(3, "0")}\\.`));
  });
  assert.ok(provider.calls.every((call) => call.method === "GET"));
  assert.ok(provider.calls.some((call) =>
    new URL(call.url).hostname === "api.github.test" &&
      new URL(call.url).searchParams.get("page") === "2"
  ));
  assert.ok(provider.calls.some((call) =>
    new URL(call.url).searchParams.get("page_token") === "second-page"
  ));
  assert.ok(provider.calls.some((call) =>
    new URL(call.url).searchParams.has("cursor")
  ));
  assert.ok(provider.calls.some((call) =>
    new URL(call.url).pathname.endsWith("/tokens") &&
      new URL(call.url).searchParams.get("include_expired") === "true"
  ));
  const r2BucketCalls = provider.calls.filter((call) =>
    new URL(call.url).pathname.includes("/r2/buckets")
  );
  assert.equal(
    r2BucketCalls.filter((call) => new URL(call.url).pathname.endsWith("/r2/buckets")).length,
    1,
    "both targets must share a single default inventory during capture"
  );
  assert.ok(r2BucketCalls.every((call) =>
    call.headers["cf-r2-jurisdiction"] === "default"
  ));
  assert.match(captured.manifest.cloudflare.workers[0].stoppedBuildsSha256, /^[0-9a-f]{64}$/);
  assert.match(
    captured.manifest.cloudflare.containers[0].inactiveDurableObjectsSha256,
    /^[0-9a-f]{64}$/
  );
});

// Keep unrelated scripts in both inventories. Matching only the two staging
// names cannot establish that an unpaginated result was complete.
async function captureWorkerInventories({ count = 4, numbered = false, change = () => {} } = {}) {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const identities = target.cloudflare.workers.map((worker) => ({
    id: worker.workerId,
    script_name: worker.scriptName,
    created_on: worker.createdOn,
    modified_on: worker.modifiedOn
  }));
  for (let index = identities.length; index < count; index++) {
    identities.push({
      id: `other-worker-id-${index}`,
      script_name: `other-script-${index}`,
      created_on: "2026-08-02T00:00:00.000Z",
      modified_on: "2026-08-03T00:00:00.000Z"
    });
  }
  const scripts = identities.map(({ id, script_name, created_on, modified_on }) => ({
    ...provider.state.workerScripts.get(script_name),
    id: script_name,
    tag: id,
    created_on,
    modified_on
  }));
  [scripts[0], scripts[1]] = [scripts[1], scripts[0]];
  let searchReads = 0;
  let scriptReads = 0;
  const { captured } = await captureFixtureTarget(target, {
    async captureFetch(input, init) {
      const url = new URL(input);
      const base = `/client/v4/accounts/${ACCOUNT}/workers/scripts`;
      if (url.pathname !== base && url.pathname !== `${base}-search`) {
        return provider.captureFetch(input, init);
      }
      assert.equal(init.method, "GET");
      assert.equal(init.headers.authorization, `Bearer ${TOKENS.observation}`);
      const body = { success: true, errors: [], messages: [], result: [] };
      if (url.pathname === base) {
        assert.equal(url.search, "");
        body.result = structuredClone(scripts);
        change("scripts", body, ++scriptReads);
      } else {
        const page = ++searchReads;
        assert.equal(url.search, `?per_page=100&page=${page}`);
        body.result = structuredClone(numbered ? identities.slice((page - 1) * 100, page * 100) : identities);
        if (numbered) {
          body.result_info = {
            page, per_page: 100, count: body.result.length, total_count: count, total_pages: Math.ceil(count / 100)
          };
        }
        change("search", body, page);
      }
      return Response.json(body);
    }
  });
  assert.deepEqual(captured.manifest, target);
  assert.equal(searchReads, numbered ? Math.ceil(count / 100) : 1);
  assert.equal(scriptReads, 3, "read the initial script list and seal both Workers independently");
}

test("Worker capture accepts a corroborated short first page and still follows complete numbered pages", async () => {
  await captureWorkerInventories({ count: 99 });
  await captureWorkerInventories({ count: 101, numbered: true });
  for (const read of [1, 2, 3]) {
    await assert.rejects(captureWorkerInventories({
      numbered: true,
      change(source, body, page) {
        if (source === "scripts" && page === read) {
          for (const row of body.result) row.tag = "other-identity";
        }
      }
    }), /Worker script tag disagrees/);
  }
  for (const count of [100, 101]) {
    await assert.rejects(captureWorkerInventories({ count }), /short first page/);
  }
  await assert.rejects(captureWorkerInventories({
    count: 101,
    numbered: true,
    change(source, body, page) {
      if (source === "search" && page === 2) delete body.result_info;
    }
  }), /pagination metadata/);
});

test("Worker capture rejects ambiguous envelopes instead of falling back from partial pagination", async () => {
  for (const source of ["search", "scripts"]) {
    for (const [name, mutate] of [
      ["missing messages", (body) => { delete body.messages; }],
      ["missing errors", (body) => { delete body.errors; }],
      ["invalid messages", (body) => { body.messages = null; }],
      ["provider notice", (body) => { body.messages = [{ message: "partial result" }]; }],
      ["provider error", (body) => { body.errors = [{ code: 1000 }]; }],
      ["failure", (body) => { body.success = false; }],
      ["cursor", (body) => { body.cursor = "next"; }],
      ["extra field", (body) => { body.more = false; }],
      ["partial metadata", (body) => { body.result_info = { page: 1 }; }],
      ["null metadata", (body) => { body.result_info = null; }]
    ]) {
      await assert.rejects(captureWorkerInventories({
        change(endpoint, body) {
          if (endpoint === source) mutate(body);
        }
      }), /Worker (?:identity|script) inventory/, `${source}: ${name}`);
    }
  }
});

test("unpaginated Worker capture requires a one-to-one match across the entire account and both rechecks", async () => {
  for (const [source, fields] of [
    ["search", ["id", "script_name", "created_on", "modified_on"]],
    ["scripts", ["id", "tag", "created_on", "modified_on"]]
  ]) {
    const cases = [
      ["missing row", (rows) => { rows.pop(); }],
      ...fields.map((field) => [`missing ${field}`, (rows) => { delete rows.at(-1)[field]; }]),
      ...fields.slice(0, 2).map((field) => [
        `duplicate ${field}`, (rows) => { rows.at(-1)[field] = rows.at(-2)[field]; }
      ]),
      ...fields.map((field) => [
        `changed ${field}`, (rows) => {
          rows.at(-1)[field] = field.endsWith("_on") ? "2026-08-04T00:00:00.000Z" : "another-worker";
        }
      ])
    ];
    for (const [name, mutate] of cases) {
      await assert.rejects(captureWorkerInventories({
        change(endpoint, body) {
          if (endpoint === source) mutate(body.result);
        }
      }), /Worker (?:identity inventory|inventories disagree)/, `${source}: ${name}`);
    }
  }
  // Mutual agreement does not make an ambiguous identifier safe.
  await assert.rejects(captureWorkerInventories({
    change(source, body) {
      const id = source === "scripts" ? "tag" : "id";
      body.result.at(-1)[id] = body.result.at(-2)[id];
    }
  }), /repeated identity/);
  for (const sealedRead of [2, 3]) {
    await assert.rejects(captureWorkerInventories({
      change(source, body, read) {
        if (source === "scripts" && read === sealedRead) body.result.at(-1).tag = "replaced-worker";
      }
    }), /Worker inventories disagree/, `sealed script read ${sealedRead}`);
  }
});

test("target capture refuses wrong identities, present jobs config, and unknown instance shapes", async () => {
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.domains.values().next().value.zone_id = "0".repeat(32);
    await assert.rejects(
      captureFixtureTarget(target, provider),
      /wrong zone or service identity/
    );
  }
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.durableObjects.set("ambiguous-orphan-namespace", {
      id: "ambiguous-orphan-namespace",
      class: target.cloudflare.workers[0].durableObjectClassName
    });
    await assert.rejects(
      captureFixtureTarget(target, provider),
      /Durable Object namespace inventory.*\.script/
    );
    assert.ok(provider.calls.every((call) => call.method === "GET"));
  }
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.domains.set("malformed-unrelated-domain", {
      id: "malformed-unrelated-domain",
      cert_id: "malformed-unrelated-certificate",
      service: "unrelated-worker",
      zone_id: ZONE,
      zone_name: "sitebehavior.org"
    });
    await assert.rejects(
      captureFixtureTarget(target, provider),
      /Worker domain .*\.hostname/
    );
    assert.ok(provider.calls.every((call) => call.method === "GET"));
  }
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.domains.values().next().value.environment = null;
    await assert.rejects(
      captureFixtureTarget(target, provider),
      /Worker domain .*\.environment/
    );
    assert.ok(provider.calls.every((call) => call.method === "GET"));
  }
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.containers.values().next().value.jobs = true;
    await assert.rejects(captureFixtureTarget(target, provider), /jobs must be absent or false/);
  }
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.containerInstances.values().next().value.durableObjects[0].unknown = true;
    await assert.rejects(captureFixtureTarget(target, provider), /unsupported provider field/);
  }
});

test("target capture inherits the bounded response ceiling and never follows with mutation", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  let calls = 0;
  await assert.rejects(
    captureStagingTeardownTargetManifest({
      stagingSourceCommit: COMMIT,
      accountId: ACCOUNT,
      zoneId: ZONE,
      credentials: exactCaptureCredentials(),
      fetchImpl: async (input, init) => {
        calls += 1;
        assert.equal(init.method, "GET");
        if (calls === 1) {
          return new Response("{}", {
            headers: {
              "content-type": "application/json",
              "content-length": String((1024 * 1024) + 1)
            }
          });
        }
        return provider.captureFetch(input, init);
      },
      persistRaw: async () => undefined,
      cloudflareApiBaseUrl: "https://api.cloudflare.test",
      githubApiBaseUrl: "https://api.github.test"
    }),
    /1048576-byte response limit/
  );
  assert.equal(calls, 1);
});

test("target capture request ceilings exactly cover every bounded endpoint and fit one App-token hour", () => {
  assert.deepEqual(STAGING_TEARDOWN_TARGET_CAPTURE_REQUEST_LIMITS, {
    cloudflareCompute: 33,
    cloudflareDns: 15,
    cloudflareR2: 14,
    cloudflareToken: 12,
    cloudflareObservation: 75,
    githubRunner: 10
  });
  assert.equal(
    STAGING_TEARDOWN_TARGET_CAPTURE_MAX_PROVIDER_MILLISECONDS,
    159 * STAGING_TEARDOWN_PROVIDER_REQUEST_TIMEOUT_MS
  );
  assert.ok(STAGING_TEARDOWN_TARGET_CAPTURE_MAX_PROVIDER_MILLISECONDS < 60 * 60_000);
});

test("duplicate exact-host certificate packs refuse before any detail request", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const dnsTarget = target.cloudflare.dns[1];
  provider.state.certificates.set("duplicate-pack-watch", {
    id: "duplicate-pack-watch",
    type: "advanced",
    hosts: [dnsTarget.hostname],
    certificates: [{
      id: "duplicate-cert-watch",
      hosts: [dnsTarget.hostname],
      status: "active"
    }],
    status: "active",
    pollsRemaining: 0
  });
  await assert.rejects(
    captureFixtureTarget(target, provider),
    /more than one live dedicated Advanced Certificate pack/
  );
  assert.equal(
    provider.calls.filter((call) =>
      /\/certificate_packs\/[^/]+$/.test(new URL(call.url).pathname)
    ).length,
    0
  );
  const listCall = provider.calls.find((call) =>
    new URL(call.url).pathname.endsWith("/certificate_packs")
  );
  assert.equal(new URL(listCall.url).search, "?status=all");
});

test("certificate inventory supports complete single-page and numbered responses only", async () => {
  for (const mode of ["single", "numbered", "duplicate", "cursor", "incomplete", "missing-next-info"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.certificates.set("shared-wildcard", {
      ...certificatePackFixture({
        id: "shared-wildcard", hostname: "*.sitebehavior.org", certificateId: "shared"
      }),
      type: "universal"
    });
    let requests = 0;
    const capture = captureFixtureTarget(target, {
      async captureFetch(input, init) {
        const url = new URL(input);
        if (!url.pathname.endsWith("/certificate_packs")) return provider.captureFetch(input, init);
        const rows = [...provider.state.certificates.values()];
        const page = ++requests;
        assert.equal(init.method, "GET");
        assert.equal(url.search, page === 1 ? "?status=all" : "?status=all&per_page=1&page=2");
        const body = { success: true, result: rows };
        if (mode === "duplicate") body.result.push(rows[0]);
        if (mode === "cursor") body.next_page_token = "unconsumed";
        if (["numbered", "incomplete", "missing-next-info"].includes(mode)) {
          body.result = [rows[page - 1]];
          body.result_info = { page, count: 1, per_page: 1, total_count: 2, total_pages: 2 };
          if (mode === "incomplete") body.result_info.total_pages = 1;
          if (mode === "missing-next-info" && page === 2) delete body.result_info;
        }
        return Response.json(body);
      }
    });
    if (mode === "single" || mode === "numbered") {
      assert.deepEqual((await capture).captured.manifest, target);
      assert.equal(requests, mode === "single" ? 1 : 2);
    } else {
      await assert.rejects(capture, /certificate pack inventory/, mode);
    }
  }
});

test("unrelated domains may omit cert_id but a watch certificate is always bound", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  provider.state.domains.set("unrelated", {
    id: "unrelated", hostname: "scan.sitebehavior.org", service: "site-behavior-lab-scanner",
    zone_id: ZONE, zone_name: "sitebehavior.org"
  });
  assert.deepEqual((await captureFixtureTarget(target, provider)).captured.manifest, target);
  const adapter = cloudflareFixtureAdapter(target, provider);
  await adapter.observe(target.cloudflare.dns[0].hostname, { phase: "before" });
  delete provider.state.domains.get(target.cloudflare.dns[1].workerDomainId).cert_id;
  await assert.rejects(captureFixtureTarget(target, provider), /cert_id/);
  await assert.rejects(adapter.observe(target.cloudflare.dns[1].hostname, { phase: "before" }), /cert_id/);
  assert.ok(provider.calls.every(({ method }) => method === "GET"));
});

test("capture exposes the complete certificate pack and supports a domain-absent pending pack", async () => {
  {
    const target = targetManifest();
    const dnsTarget = target.cloudflare.dns[1];
    const pendingPack = certificatePackFixture({
      id: dnsTarget.certificatePackId,
      hostname: dnsTarget.hostname,
      certificateId: null,
      status: "pending_validation"
    });
    dnsTarget.workerDomainExpectedPresent = false;
    dnsTarget.workerDomainId = null;
    dnsTarget.workerDomainCertId = null;
    dnsTarget.certificatePack = projectStagingTeardownCertificatePack(
      pendingPack,
      "pending recovery fixture certificate pack"
    );
    dnsTarget.certificatePackSha256 = certificatePackSha256(pendingPack);
    const provider = fixtureProvider(target);
    provider.state.certificates.set(dnsTarget.certificatePackId, {
      ...structuredClone(pendingPack),
      pollsRemaining: 0
    });
    const { captured } = await captureFixtureTarget(target, provider);
    assert.deepEqual(captured.manifest, target);
    assert.equal(captured.manifest.cloudflare.dns[1].workerDomainCertId, null);
    assert.deepEqual(captured.manifest.cloudflare.dns[1].certificatePack.certificates, []);
  }
  {
    const target = targetManifest();
    const dnsTarget = target.cloudflare.dns[1];
    const completePack = certificatePackFixture({
      id: dnsTarget.certificatePackId,
      hostname: dnsTarget.hostname,
      certificateId: dnsTarget.workerDomainCertId,
      certificates: [
        { id: dnsTarget.workerDomainCertId, hosts: [dnsTarget.hostname], status: "active" },
        { id: "same-host-renewal-certificate", hosts: [dnsTarget.hostname], status: "pending_issuance" }
      ]
    });
    dnsTarget.certificatePack = projectStagingTeardownCertificatePack(
      completePack,
      "complete multi-child fixture certificate pack"
    );
    dnsTarget.certificatePackSha256 = certificatePackSha256(completePack);
    const provider = fixtureProvider(target);
    provider.state.certificates.set(dnsTarget.certificatePackId, {
      ...structuredClone(completePack),
      pollsRemaining: 0
    });
    const { captured } = await captureFixtureTarget(target, provider);
    assert.deepEqual(captured.manifest, target);
    assert.equal(captured.manifest.cloudflare.dns[1].certificatePack.certificates.length, 2);
  }
  {
    const target = targetManifest();
    const dnsTarget = target.cloudflare.dns[1];
    const provider = fixtureProvider(target);
    provider.state.certificates.get(dnsTarget.certificatePackId).certificates.push({
      id: "off-host-certificate",
      hosts: ["production.sitebehavior.org"],
      status: "active"
    });
    await assert.rejects(
      captureFixtureTarget(target, provider),
      /off-target certificate/
    );
    assert.ok(provider.calls.every((call) => call.method === "GET"));
  }
});

test("capture accepts omitted R2 bucket defaults and refuses an undocumented object wrapper", async () => {
  {
    const target = targetManifest();
    for (const bucket of target.cloudflare.buckets) bucket.expectedLocation = null;
    const provider = fixtureProvider(target);
    for (const bucket of provider.state.buckets.values()) {
      delete bucket.jurisdiction;
      delete bucket.location;
      delete bucket.storage_class;
    }
    const { captured } = await captureFixtureTarget(target, provider);
    assert.deepEqual(captured.manifest, target);
  }
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    await assert.rejects(
      captureStagingTeardownTargetManifest({
        stagingSourceCommit: COMMIT,
        accountId: ACCOUNT,
        zoneId: ZONE,
        credentials: exactCaptureCredentials(),
        fetchImpl: async (input, init) => {
          const url = input instanceof URL ? input : new URL(input);
          const response = await provider.captureFetch(input, init);
          if (!/\/r2\/buckets\/[^/]+\/objects$/.test(url.pathname)) return response;
          const body = await fixtureResponseJson(response);
          body.result = { objects: body.result };
          return new Response(JSON.stringify(body), {
            headers: { "content-type": "application/json" }
          });
        },
        persistRaw: async () => undefined,
        cloudflareApiBaseUrl: "https://api.cloudflare.test",
        githubApiBaseUrl: "https://api.github.test"
      }),
      /R2 object inventory.*unsupported provider shape/
    );
  }
});

test("scanner capture accepts short application and instance pages and derives namespace pages from total_count", async () => {
  const target = scannerOnlyTarget();
  const provider = fixtureProvider(target, { compactComputePages: true });
  const { captured } = await captureFixtureTarget(target, provider);
  assert.deepEqual(captured.manifest, target);
  assert.ok(provider.calls.every(({ method }) => method === "GET"));
});

test("Worker domains and empty DNS results must confirm a complete inventory", async () => {
  for (const [path, mutate, pattern] of [
    ["/workers/domains", (body) => { body.next_page_token = "next"; }, /unsupported pagination/],
    ["/workers/domains", (body) => { body.result_info.total_count += 1; }, /complete single-page/],
    ["/workers/domains", (body) => { body.result_info.page = 2; }, /complete single-page/],
    ["/workers/domains", (body) => { body.errors = [{ code: 10003 }]; }, /reported provider errors/],
    ["/workers/domains", (body) => { body.success = false; }, /did not report success/],
    ["/dns_records", (body) => { body.result_info.total_pages = 2; }, /pagination|total_pages/]
  ]) {
    const target = scannerOnlyTarget();
    const provider = fixtureProvider(target, { compactComputePages: true });
    const alter = (fetch) => async (input, init) => {
      const response = await fetch(input, init);
      if (!new URL(input).pathname.endsWith(path)) return response;
      const body = await fixtureResponseJson(response);
      if (path === "/dns_records" && body.result.length) return Response.json(body);
      mutate(body);
      return Response.json(body);
    };
    await assert.rejects(captureFixtureTarget(target, { captureFetch: alter(provider.captureFetch) }), pattern);
    if (path === "/workers/domains") {
      const adapter = cloudflareFixtureAdapter(target, { fetch: alter(provider.fetch) });
      await assert.rejects(adapter.observe(target.cloudflare.dns[0].logicalName, { phase: "before" }), pattern);
    }
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("capture and teardown reject ambiguous compute inventories before mutation", async () => {
  const namespaces = "/workers/durable_objects/namespaces";
  const applications = "/containers/dash/applications";
  const instances = "/instances";
  for (const [endpoint, fault, mutate, expectedError] of [
    [namespaces, "failed response", (body) => { body.success = false; }, /did not report success/],
    [namespaces, "provider errors", (body) => { body.errors = [{ code: 10003 }]; }, /reported provider errors/],
    [namespaces, "top-level continuation", (body) => { body.cursor = "next"; }, /unsupported pagination/],
    [namespaces, "missing total", (body) => { delete body.result_info.total_count; }],
    [namespaces, "unexpected page", (body) => { body.result_info.page = 2; }],
    [namespaces, "unknown cursor", (body) => { body.result_info.cursor = "unconsumed"; }],
    [namespaces, "contradictory count", (body) => { body.result_info.count = 0; }],
    [namespaces, "truncated page", (body) => { body.result_info.total_count = 101; }],
    [namespaces, "contradictory page total", (body) => { body.result_info.total_pages = 2; }],
    ...[applications, instances].flatMap((path) => [
      [path, "top-level next page", (body) => { body.next_page_token = "next"; }, /unsupported pagination/],
      [path, "top-level cursor", (body) => { body.cursor = "next"; }, /unsupported pagination/],
      [path, "empty metadata", (body) => { body.result_info = {}; }],
      [path, "unexpected page size", (body) => { body.result_info.per_page = 50; }],
      [path, "unknown cursor", (body) => { body.result_info.cursor = "unconsumed"; }],
      [path, "wrong page token", (body) => { body.result_info.page_token = "other"; }],
      [path, "short page with continuation", (body) => { body.result_info.next_page_token = "next"; }]
    ]),
    [applications, "full page without continuation", (body) => {
      for (let i = 1; i < 100; i++) body.result.push({ id: `app-${i}`, name: `app-${i}` });
    }, /full container application page/],
    [instances, "full page without continuation", (body) => {
      body.result.durable_objects = Array.from({ length: 100 }, (_, i) => ({
        id: `inactive-${i}`, assigned_at: "2026-08-01T00:00:50.000Z", name: `completed-${i}`
      }));
    }, /full container instance page/],
    [instances, "missing placements", (body) => { delete body.result.instances; }, /instance page/],
    [instances, "malformed objects", (body) => { body.result.durable_objects = null; }, /Durable Object page/],
    [instances, "active placement", (body) => {
      body.result.instances.push({ id: "running-placement" });
    }, /live or nonterminal container placement/]
  ]) {
    const target = scannerOnlyTarget();
    const provider = fixtureProvider(target, { compactComputePages: true });
    const malformed = (fetch) => async (input, init) => {
      const response = await fetch(input, init);
      if (!new URL(input).pathname.endsWith(endpoint)) return response;
      const body = await fixtureResponseJson(response);
      mutate(body);
      return Response.json(body);
    };
    const subject = endpoint === namespaces ? target.cloudflare.workers[0] : target.cloudflare.containers[0];
    const pattern = expectedError ?? (endpoint === namespaces
      ? /namespace.*(?:pag|count|total|result_info|metadata)/i
      : /container.*(?:pag|token|result_info)/i);
    const label = `${endpoint} ${fault}`;
    await assert.rejects(
      captureFixtureTarget(target, { captureFetch: malformed(provider.captureFetch) }),
      pattern, label
    );
    const adapter = cloudflareFixtureAdapter(target, { fetch: malformed(provider.fetch) });
    await assert.rejects(adapter.observe(subject.logicalName, { phase: "before" }), pattern, label);
    assert.equal(provider.calls.filter(({ url }) => new URL(url).pathname.endsWith(endpoint)).length, 2, label);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), label);
  }
});

test("capture refuses incomplete container application and instance pagination", async () => {
  for (const nextPageToken of [undefined, "", null]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    await assert.rejects(
      captureStagingTeardownTargetManifest({
        stagingSourceCommit: COMMIT,
        accountId: ACCOUNT,
        zoneId: ZONE,
        credentials: exactCaptureCredentials(),
        fetchImpl: async (input, init) => {
          const url = input instanceof URL ? input : new URL(input);
          const response = await provider.captureFetch(input, init);
          if (!url.pathname.endsWith("/containers/dash/applications") ||
              url.searchParams.has("page_token")) return response;
          const body = await fixtureResponseJson(response);
          if (nextPageToken === undefined) delete body.result_info;
          else body.result_info.next_page_token = nextPageToken;
          return new Response(JSON.stringify(body), {
            headers: { "content-type": "application/json" }
          });
        },
        persistRaw: async () => undefined,
        cloudflareApiBaseUrl: "https://api.cloudflare.test",
        githubApiBaseUrl: "https://api.github.test"
      }),
      /container application pagination|full container application page/
    );
  }

  const target = targetManifest();
  const provider = fixtureProvider(target);
  const container = target.cloudflare.containers[0];
  provider.state.containerInstances.get(container.applicationId).durableObjects =
    Array.from({ length: 100 }, (_, index) => ({
      id: `inactive-terminal-${String(index).padStart(3, "0")}`,
      assigned_at: "2026-08-01T00:00:50.000Z",
      name: `inactive-terminal-${index}`
    }));
  await assert.rejects(
    captureFixtureTarget(target, provider),
    /full container instance page omitted a continuation token/
  );
});

test("capture derives account-token pages without total_pages and refuses malformed or truncated pages", async () => {
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.credentials.values().next().value.status = "expired";
    const { captured } = await captureFixtureTarget(target, provider);
    assert.equal(captured.manifest.cloudflare.credentialSets[0].expectedPresent, true);
  }
  for (const mutation of [
    (body) => { body.result_info.count += 1; },
    (body) => { body.result_info.cursor = "more"; },
    (body) => { body.cursor = "unconsumed"; },
    (body) => { body.result_info.total_count = 51; }
  ]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    await assert.rejects(
      captureStagingTeardownTargetManifest({
        stagingSourceCommit: COMMIT,
        accountId: ACCOUNT,
        zoneId: ZONE,
        credentials: exactCaptureCredentials(),
        fetchImpl: async (input, init) => {
          const url = input instanceof URL ? input : new URL(input);
          const response = await provider.captureFetch(input, init);
          if (!url.pathname.endsWith("/tokens")) return response;
          const body = await fixtureResponseJson(response);
          mutation(body);
          return new Response(JSON.stringify(body), {
            headers: { "content-type": "application/json" }
          });
        },
        persistRaw: async () => undefined,
        cloudflareApiBaseUrl: "https://api.cloudflare.test",
        githubApiBaseUrl: "https://api.github.test"
      }),
      /pagination|result_info\.count|page is incomplete/
    );
  }
});

test("capture uses the raw provider-final rollout cursor and refuses progressing rollouts", async () => {
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const applicationId = target.cloudflare.containers[0].applicationId;
    const rollouts = [
      containerRolloutFixture({ id: "z-rollout-first", applicationId, index: 0 }),
      ...Array.from({ length: 99 }, (_, index) => containerRolloutFixture({
        id: `rollout-${String(index + 1).padStart(3, "0")}`,
        applicationId,
        index: index + 1
      })),
      containerRolloutFixture({ id: "rollout-tail", applicationId, index: 100 })
    ];
    provider.state.containerRollouts.set(applicationId, rollouts);
    await captureFixtureTarget(target, provider);
    const secondPage = provider.calls.find((call) => {
      const url = new URL(call.url);
      return url.pathname.endsWith(`/${applicationId}/rollouts`) &&
        url.searchParams.has("last");
    });
    assert.equal(new URL(secondPage.url).searchParams.get("last"), "rollout-099");
  }
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.containerRollouts.values().next().value[0].status = "progressing";
    await assert.rejects(captureFixtureTarget(target, provider), /terminal container rollout/);
  }
});

test("capture refuses Worker Build drift and non-NFC nested provider metadata", async () => {
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const workerId = target.cloudflare.workers[0].workerId;
    let matchingBuildReads = 0;
    await assert.rejects(
      captureStagingTeardownTargetManifest({
        stagingSourceCommit: COMMIT,
        accountId: ACCOUNT,
        zoneId: ZONE,
        credentials: exactCaptureCredentials(),
        fetchImpl: async (input, init) => {
          const url = input instanceof URL ? input : new URL(input);
          if (url.pathname.endsWith(`/builds/workers/${workerId}/builds`)) {
            matchingBuildReads += 1;
            if (matchingBuildReads === 2) {
              provider.state.workerBuildExecutions.set(workerId, [{
                build_uuid: "123e4567-e89b-42d3-a456-426614174111",
                build_outcome: "success",
                status: "stopped"
              }]);
            }
          }
          return provider.captureFetch(input, init);
        },
        persistRaw: async () => undefined,
        cloudflareApiBaseUrl: "https://api.cloudflare.test",
        githubApiBaseUrl: "https://api.github.test"
      }),
      /Worker Builds changed while sealing/
    );
  }
  {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const firstBucket = provider.state.buckets.values().next().value;
    firstBucket.objects.values().next().value.custom_metadata = {
      "é": "first",
      "e\u0301": "second"
    };
    await assert.rejects(
      captureFixtureTarget(target, provider),
      /bounded canonical JSON|NFC|bounded, strict UTF-8 JSON/
    );
  }
});

test("R2 object-key encoding preserves slashes, encodes reserved/Unicode bytes, and refuses dot traversal", () => {
  assert.equal(
    encodeCloudflareR2ObjectKeyPath("reports/a b%?#.json"),
    "reports/a%20b%25%3F%23.json"
  );
  assert.equal(
    encodeCloudflareR2ObjectKeyPath("資料/é!()*'.json"),
    "%E8%B3%87%E6%96%99/%C3%A9%21%28%29%2A%27.json"
  );
  assert.equal(
    encodeCloudflareR2ObjectKeyPath("reports/%2e%2e/literal"),
    "reports/%252e%252e/literal"
  );
  for (const key of ["../x", "a/./b", "a/../../b"]) {
    assert.throws(
      () => encodeCloudflareR2ObjectKeyPath(key),
      /must not contain traversal-like dot path segments/
    );
  }
});

test("target projection ordering uses deterministic code units for non-ASCII R2 keys", () => {
  assert.equal(
    sha256Bytes(serializeCanonicalEvidence("reports/e\u0301.json")),
    sha256Bytes(serializeCanonicalEvidence("reports/é.json")),
    "canon-v1 intentionally normalizes strings, so exact teardown admission must refuse NFD"
  );
  assert.throws(
    () => projectStagingTeardownR2Object({
      key: "reports/e\u0301.json",
      etag: "etag",
      size: 1,
      last_modified: "2026-08-01T00:00:00.000Z",
      ssec: false,
      storage_class: "Standard",
      custom_metadata: {},
      http_metadata: {}
    }),
    /R2 object key must already be NFC/
  );
  const objects = ["reports/é.json", "reports/資料.json", "reports/z.json", "reports/ä.json"]
    .map((key, index) => projectStagingTeardownR2Object({
      key,
      etag: `etag-${index}`,
      size: index + 1,
      last_modified: `2026-08-01T00:00:0${index}.000Z`,
      ssec: false,
      storage_class: "Standard",
      custom_metadata: {},
      http_metadata: {}
    }))
    .sort((left, right) => compareStagingTeardownCodeUnits(left.key, right.key));
  assert.deepEqual(
    objects.map((object) => object.key),
    ["reports/z.json", "reports/ä.json", "reports/é.json", "reports/資料.json"]
  );
  assert.equal(
    stagingTeardownProjectionSha256(objects),
    "09a3f027c2ba6db62b48fbed3229ee7de82e81653d532fce64a20173e522cd7a"
  );
});

test("the scanner provisioning policy installs the exact lifecycle required for teardown", () => {
  const policy = JSON.parse(readFileSync("scripts/staging-scanner-r2-lifecycle.json", "utf8"));
  assert.deepEqual(policy, { rules: stagingLifecycleRules() });
  const target = targetManifest();
  target.cloudflare.buckets[0].expectedLifecycleRules = policy.rules;
  validateStagingTeardownTargetManifest(target, COMMIT);
});

test("target manifests reject duplicate keys, excessive depth, Unicode byte overflow, and production policy", () => {
  const valid = targetManifest();
  assert.equal(validateStagingTeardownTargetManifest(valid, COMMIT), valid);

  const wire = JSON.stringify(valid);
  assert.throws(
    () => parseStagingTeardownTargetManifest(
      wire.replace('{"schemaVersion":2', '{"schemaVersion":2,"schemaVersion":2'),
      COMMIT
    ),
    /bounded strict JSON without duplicate keys/
  );

  const decomposedR2Key = targetManifest();
  decomposedR2Key.cloudflare.buckets[0].objects[1].key = "reports/e\u0301.json";
  assert.throws(
    () => validateStagingTeardownTargetManifest(decomposedR2Key, COMMIT),
    /must already be NFC/
  );
  assert.throws(
    () => parseStagingTeardownTargetManifest(`${"[".repeat(129)}0${"]".repeat(129)}`, COMMIT),
    /bounded strict JSON without duplicate keys/
  );
  assert.throws(
    () => parseStagingTeardownTargetManifest(`"${"é".repeat(300_000)}"`, COMMIT),
    /2 through 49152 UTF-8 bytes/
  );

  const production = structuredClone(valid);
  production.cloudflare.credentialSets[0].expectedPolicies[0].resources = {
    [`com.cloudflare.edge.r2.bucket.${ACCOUNT}_default_site-behavior-lab-reports`]: "*"
  };
  production.cloudflare.credentialSets[0].expectedPolicySha256 = sha256Bytes(
    serializeCanonicalEvidence(production.cloudflare.credentialSets[0].expectedPolicies)
  );
  assert.throws(
    () => validateStagingTeardownTargetManifest(production, COMMIT),
    /must select only the exact default-jurisdiction staging bucket/
  );

  const wildcard = structuredClone(valid);
  wildcard.cloudflare.credentialSets[0].expectedPolicies[0].resources[
    `com.cloudflare.api.account.${ACCOUNT}`
  ] = "*";
  wildcard.cloudflare.credentialSets[0].expectedPolicySha256 = sha256Bytes(
    serializeCanonicalEvidence(wildcard.cloudflare.credentialSets[0].expectedPolicies)
  );
  assert.throws(
    () => validateStagingTeardownTargetManifest(wildcard, COMMIT),
    /must select only the exact default-jurisdiction staging bucket/
  );

  const secretOverflow = structuredClone(valid);
  secretOverflow.cloudflare.buckets[0].objects = Array.from(
    { length: 180 },
    (_, index) => stagingObject(
      `reports/${String(index).padStart(3, "0")}-${"x".repeat(280)}.json`,
      index
    )
  );
  secretOverflow.cloudflare.buckets[1].objects = [];
  assert.throws(
    () => validateStagingTeardownTargetManifest(secretOverflow, COMMIT),
    /exceeds the 49152-byte GitHub Actions secret limit/
  );

  const missingGeneratedCertificate = targetManifest();
  missingGeneratedCertificate.cloudflare.dns[1].certificatePackId = null;
  missingGeneratedCertificate.cloudflare.dns[1].certificateHosts = [];
  missingGeneratedCertificate.cloudflare.dns[1].certificatePack = null;
  missingGeneratedCertificate.cloudflare.dns[1].certificatePackSha256 = null;
  assert.throws(
    () => validateStagingTeardownTargetManifest(missingGeneratedCertificate, COMMIT),
    /must pin the Advanced Certificate generated for every present Worker custom domain/
  );
});

test("protected account and zone identities must match before any provider request", () => {
  let fetched = false;
  const common = {
    targetManifest: targetManifest(),
    trustedCommit: COMMIT,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: async () => { fetched = true; throw new Error("must not fetch"); }
  };
  assert.throws(
    () => createCompositeStagingTeardownProviderAdapter({
      ...common,
      trustedCloudflareAccountId: "0".repeat(32),
      trustedCloudflareZoneId: ZONE
    }),
    /must equal protected CLOUDFLARE_ACCOUNT_ID/
  );
  assert.throws(
    () => createCompositeStagingTeardownProviderAdapter({
      ...common,
      trustedCloudflareAccountId: ACCOUNT,
      trustedCloudflareZoneId: "0".repeat(32)
    }),
    /must equal protected STAGING_TEARDOWN_CF_ZONE_ID/
  );
  assert.throws(() => createCompositeStagingTeardownProviderAdapter({
    ...common,
    trustedCloudflareAccountId: ACCOUNT,
    trustedCloudflareZoneId: ZONE
  }), /private raw sink/);
  assert.doesNotThrow(() => createCompositeStagingTeardownProviderAdapter({
    ...common,
    persistRaw: async () => undefined,
    trustedCloudflareAccountId: ACCOUNT,
    trustedCloudflareZoneId: ZONE
  }));
  assert.throws(
    () => createCompositeStagingTeardownProviderAdapter({
      ...common,
      credentials: {
        ...exactCredentials(),
        githubRunnerAdminToken: TOKENS.github
      },
      trustedCloudflareAccountId: ACCOUNT,
      trustedCloudflareZoneId: ZONE
    }),
    /one GitHub runner token provider/
  );
  assert.equal(fetched, false);
});

test("hosted teardown rejects any shared Cloudflare token before inventory", () => {
  const credentials = exactCredentials();
  const names = Object.keys(credentials).filter((name) => name.startsWith("cloudflare"));
  assert.equal(names.length, 6);
  for (const [index, name] of names.entries()) {
    for (const other of names.slice(index + 1)) {
      assert.throws(
        () => createCompositeStagingTeardownProviderAdapter({
          targetManifest: targetManifest(),
          trustedCommit: COMMIT,
          trustedCloudflareAccountId: ACCOUNT,
          trustedCloudflareZoneId: ZONE,
          credentials: { ...credentials, [name]: credentials[other] },
          sessionId: SESSION_ID,
          fetchImpl: async () => { throw new Error("must not fetch"); }
        }),
        /six Cloudflare authorities must be distinct/,
        `${name} and ${other}`
      );
    }
  }
});

test("non-NFC live provider state is refused before any destructive request", async () => {
  for (const surface of ["r2-key", "dns-settings-key", "worker-plaintext-value"]) {
    const target = targetManifest();
    if (surface === "r2-key") {
      target.cloudflare.buckets[0].objects[1].key = "reports/é.json";
    }
    const provider = fixtureProvider(target);
    let logicalName;
    if (surface === "r2-key") {
      const bucketTarget = target.cloudflare.buckets[0];
      const bucket = provider.state.buckets.get(bucketTarget.bucketName);
      const composed = bucket.objects.get("reports/é.json");
      bucket.objects.delete("reports/é.json");
      bucket.objects.set("reports/e\u0301.json", {
        ...composed,
        key: "reports/e\u0301.json"
      });
      logicalName = bucketTarget.logicalName;
    } else if (surface === "dns-settings-key") {
      const dnsTarget = target.cloudflare.dns[0];
      provider.state.dnsRecords.get(dnsTarget.dnsRecords[0].id).settings = {
        ["e\u0301"]: "changed"
      };
      logicalName = dnsTarget.logicalName;
    } else {
      const worker = target.cloudflare.workers[0];
      const binding = provider.state.workerVersionSettings.get(worker.scriptName)
        .bindings.find((entry) => entry.type === "plain_text");
      binding.text = "e\u0301";
      logicalName = worker.logicalName;
    }
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(
      adapter.observe(logicalName, { phase: "before" }),
      /did not return bounded, strict UTF-8 JSON/
    );
    assert.equal(
      provider.calls.some((call) => call.method === "DELETE"),
      false,
      `${surface} must fail before mutation`
    );
  }
});

test("explicit malformed optional state and lossy wrappers refuse before mutation", async () => {
  const cases = [
    {
      name: "dns-tags-null",
      resource: "dns",
      mutate(target, state) {
        state.dnsRecords.get(target.cloudflare.dns[0].dnsRecords[0].id).tags = null;
      }
    },
    {
      name: "dns-settings-null",
      resource: "dns",
      mutate(target, state) {
        state.dnsRecords.get(target.cloudflare.dns[0].dnsRecords[0].id).settings = null;
      }
    },
    {
      name: "dns-comment-modified-null",
      resource: "dns",
      mutate(target, state) {
        state.dnsRecords.get(target.cloudflare.dns[0].dnsRecords[0].id)
          .comment_modified_on = null;
      }
    },
    {
      name: "dns-tags-modified-null",
      resource: "dns",
      mutate(target, state) {
        state.dnsRecords.get(target.cloudflare.dns[0].dnsRecords[0].id)
          .tags_modified_on = null;
      }
    },
    {
      name: "r2-custom-metadata-null",
      resource: "bucket",
      mutate(target, state) {
        state.buckets.get(target.cloudflare.buckets[0].bucketName)
          .objects.values().next().value.custom_metadata = null;
      }
    },
    {
      name: "r2-http-metadata-null",
      resource: "bucket",
      mutate(target, state) {
        state.buckets.get(target.cloudflare.buckets[0].bucketName)
          .objects.values().next().value.http_metadata = null;
      }
    },
    {
      name: "lifecycle-transitions-null",
      resource: "bucket",
      mutate(target, state) {
        state.buckets.get(target.cloudflare.buckets[0].bucketName)
          .lifecycleRules[0].storageClassTransitions = null;
      }
    },
    {
      name: "worker-settings-bindings-null",
      resource: "worker",
      mutate(target, state) {
        state.workerVersionSettings.get(target.cloudflare.workers[0].scriptName).bindings = null;
      }
    },
    {
      name: "worker-version-bindings-null",
      resource: "worker",
      mutate(target, state) {
        state.workerVersions.get(target.cloudflare.workers[0].scriptName)[0]
          .resources.bindings = null;
      }
    },
    {
      name: "worker-deployment-wrapper-sibling",
      resource: "worker",
      mutate(target, state) {
        state.workerDeployments.get(target.cloudflare.workers[0].scriptName).has_more = true;
      }
    },
    {
      name: "container-deployment-wrapper-sibling",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containerDeployments.set(container.applicationId, {
          deployments: state.containerDeployments.get(container.applicationId),
          has_more: true
        });
      }
    },
    {
      name: "container-deployment-wrapper",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containerDeployments.set(container.applicationId, {
          deployments: state.containerDeployments.get(container.applicationId)
        });
      }
    },
    {
      name: "container-rollout-wrapper",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containerRollouts.set(container.applicationId, {
          rollouts: state.containerRollouts.get(container.applicationId)
        });
      }
    },
    {
      name: "container-deployment-missing-required-field",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        delete state.containerDeployments.get(container.applicationId)[0].placements_ref;
      }
    },
    {
      name: "container-deployment-null-optional-field",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containerDeployments.get(container.applicationId)[0].current_placement = null;
      }
    },
    {
      name: "container-application-malformed-updated-at",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containers.get(container.applicationId).updated_at = "not-a-timestamp";
      }
    },
    {
      name: "container-application-desired-instance",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containers.get(container.applicationId).instances = 1;
      }
    },
    {
      name: "container-application-active-rollout",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containers.get(container.applicationId).active_rollout_id = null;
      }
    },
    {
      name: "container-application-active-health",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containers.get(container.applicationId).health = {
          instances: { active: 1, healthy: 0, failed: 0, starting: 0, scheduling: 0 }
        };
      }
    },
    {
      name: "container-rollout-missing-required-field",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        delete state.containerRollouts.get(container.applicationId)[0].health;
      }
    },
    {
      name: "container-rollout-null-optional-field",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containerRollouts.get(container.applicationId)[0].started_at = null;
      }
    },
    {
      name: "container-rollout-zero-step-id",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containerRollouts.get(container.applicationId)[0].steps[0].id = 0;
      }
    },
    {
      name: "container-rollout-step-below-minimum",
      resource: "container",
      mutate(target, state) {
        const container = target.cloudflare.containers[0];
        state.containerRollouts.get(container.applicationId)[0]
          .steps[0].step_size.percentage = 9;
      }
    }
  ];
  for (const testCase of cases) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    testCase.mutate(target, provider.state);
    const logicalName = testCase.resource === "dns"
      ? target.cloudflare.dns[0].logicalName
      : testCase.resource === "bucket"
        ? target.cloudflare.buckets[0].logicalName
        : testCase.resource === "worker"
          ? target.cloudflare.workers[0].logicalName
          : target.cloudflare.containers[0].logicalName;
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(
      adapter.observe(logicalName, { phase: "before" })
    );
    assert.equal(
      provider.calls.some((call) => call.method === "DELETE"),
      false,
      `${testCase.name} must fail before mutation`
    );
  }
});

test("runner label expansion and an over-budget R2 allowlist are refused pre-mutation", () => {
  const extraLabel = targetManifest();
  extraLabel.github.runner.labels = [
    "Linux",
    "X64",
    "durable-replay-staging",
    "extra",
    "self-hosted"
  ];
  assert.throws(
    () => validateStagingTeardownTargetManifest(extraLabel, COMMIT),
    /GitHub runner labels must be exactly/
  );

  const tooMany = targetManifest();
  tooMany.cloudflare.buckets[0].objects = Array.from(
    { length: 201 },
    (_, index) => stagingObject(`reports/${String(index).padStart(3, "0")}.json`, index)
  );
  tooMany.cloudflare.buckets[1].objects = [];
  assert.throws(
    () => validateStagingTeardownTargetManifest(tooMany, COMMIT),
    /may delete at most 180 objects across both buckets/
  );

  const tooManyDns = targetManifest();
  tooManyDns.cloudflare.dns[1].dnsRecords = Array.from({ length: 20 }, (_, index) =>
    stagingDnsRecord({
      id: `dns-${String(index).padStart(2, "0")}`,
      name: "scan-watch-staging.sitebehavior.org",
      content: "site-behavior-lab-watch-staging.workers.dev",
      minute: "00"
    })
  );
  assert.throws(
    () => validateStagingTeardownTargetManifest(tooManyDns, COMMIT),
    /may delete at most 20 exact records/
  );
});

test("every provider authority reserves enough requests for its worst-case post-mutation proof", () => {
  assert.deepEqual(STAGING_TEARDOWN_PROVIDER_REQUEST_BUDGET_PROOF, {
    cloudflareCompute: 212,
    cloudflareDns: 163,
    cloudflareR2: 225,
    cloudflareR2Inventory: 17,
    cloudflareR2Configuration: 61,
    cloudflareTokenAdmin: 101,
    cloudflareEmailAndRouteObservation: 212,
    cloudflareDeployHooks: 4,
    cloudflareWorkerProjectionObservation: 120,
    cloudflareR2WriterWorkerObservation: 183,
    cloudflareR2WriterPipelineObservation: 30,
    cloudflareCatalogObservation: 4,
    githubAppCredential: 32,
    githubRunnerAdmin: 33
  });
  for (const requests of Object.values(STAGING_TEARDOWN_PROVIDER_REQUEST_BUDGET_PROOF)) {
    assert.ok(requests <= 250, "no bounded helper client may reach its local request cap after mutation");
  }
  assert.deepEqual(STAGING_TEARDOWN_PROVIDER_AUTHORITY_BUDGET_PROOF, {
    cloudflareComputeToken: 212,
    cloudflareDnsToken: 163,
    cloudflareR2Token: 303,
    cloudflareTokenAdminToken: 101,
    cloudflareDeployHooksToken: 4,
    cloudflareObservationToken: 549,
    githubAppCredential: 32,
    githubRunnerInstallationToken: 33
  });
  assert.equal(
    Object.values(STAGING_TEARDOWN_PROVIDER_AUTHORITY_BUDGET_PROOF)
      .reduce((total, requests) => total + requests, 0),
    Object.values(STAGING_TEARDOWN_PROVIDER_REQUEST_BUDGET_PROOF)
      .reduce((total, requests) => total + requests, 0),
    "per-token ledgers must account for every bounded helper-client request exactly once"
  );

  const target = targetManifest();
  const cloudflare = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: async () => { throw new Error("budget snapshot must not perform HTTP"); },
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  const snapshots = cloudflare.requestBudgetSnapshot();
  assert.deepEqual(
    Object.fromEntries(Object.entries(snapshots).map(([name, snapshot]) => [name, snapshot.requestLimit])),
    { compute: 212, dns: 163, r2: 303, tokenAdmin: 101, deployHooks: 4, observation: 549 }
  );
  for (const snapshot of Object.values(snapshots)) {
    assert.equal(snapshot.requestCount, 0);
    assert.equal(
      snapshot.deadlineBudgetMilliseconds,
      snapshot.requestLimit * STAGING_TEARDOWN_PROVIDER_REQUEST_TIMEOUT_MS,
      "each shared token ledger reserves exactly one timeout window per proven request"
    );
  }
  const github = createGithubStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: async () => { throw new Error("budget snapshot must not perform HTTP"); },
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.github.test"
  });
  assert.equal(github.requestBudgetSnapshot().requestLimit, 33);
  const workflow = readFileSync(".github/workflows/staging-teardown-evidence.yml", "utf8");
  const timeoutMinutes = Number(workflow.match(/timeout-minutes:\s*(\d+)/)?.[1]);
  assert.ok(
    timeoutMinutes * 60_000 >=
      STAGING_TEARDOWN_PROVIDER_WORST_CASE_MILLISECONDS +
        STAGING_TEARDOWN_WORKFLOW_NON_PROVIDER_RESERVE_MILLISECONDS,
    "hosted timeout must cover every provider timeout plus bootstrap and finalization reserve"
  );
  assert.ok(
    STAGING_TEARDOWN_GITHUB_APP_TOKEN_REFRESH_MAX_COUNT *
      (STAGING_TEARDOWN_GITHUB_APP_TOKEN_MINIMUM_LIFETIME_MS -
        STAGING_TEARDOWN_GITHUB_APP_TOKEN_REFRESH_SKEW_MS) >=
      STAGING_TEARDOWN_PROVIDER_WORST_CASE_MILLISECONDS,
    "bounded just-in-time App refreshes must cover the complete provider worst case"
  );
});

test("staging R2 writers are revoked before container and bucket deletion", () => {
  for (const credential of [
    "durable-replay-staging-only-authority",
    "encrypted-watch-staging-only-authority"
  ]) {
    const credentialIndex = STAGING_TEARDOWN_REMOVAL_ORDER.indexOf(credential);
    for (const later of [
      "site-behavior-lab-scanner-staging-container",
      "site-behavior-lab-watch-staging-container",
      "site-behavior-lab-reports-staging",
      "site-behavior-lab-reports-watch-staging"
    ]) {
      assert.ok(credentialIndex < STAGING_TEARDOWN_REMOVAL_ORDER.indexOf(later));
    }
  }
});

function harmlessPipelineSinks(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `pipeline-sink-${String(index).padStart(3, "0")}`,
    type: index % 2 === 0 ? "r2" : "r2_data_catalog",
    config: {
      account_id: ACCOUNT,
      bucket: `unrelated-pipeline-bucket-${String(index).padStart(3, "0")}`
    }
  }));
}

function harmlessSlurperJobs(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `slurper-job-${String(index).padStart(3, "0")}`,
    status: "completed",
    source: { bucket: `source-${index}`, vendor: "s3" },
    target: { bucket: `unrelated-target-${index}`, vendor: "r2" }
  }));
}

function harmlessAccountTokens(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: (index + 256).toString(16).padStart(32, "0"),
    name: `harmless-account-token-${index}`,
    policies: [],
    status: "active"
  }));
}

function cloudflareFixtureAdapter(target, provider) {
  return createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    sleepImpl: async () => undefined,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
}

test("recently expired canonical credentials remain visible and are revoked", async () => {
  const target = targetManifest();
  const credential = target.cloudflare.credentialSets[0];
  const provider = fixtureProvider(target);
  provider.state.credentials.get(credential.tokenId).status = "expired";
  const adapter = cloudflareFixtureAdapter(target, provider);
  const before = await adapter.observe(credential.logicalName, { phase: "before" });
  assert.equal(before.state, "present");
  await adapter.remove(credential.logicalName, before.externalIds);
  assert.equal(provider.state.credentials.has(credential.tokenId), false);
  assert.ok(
    provider.calls.filter((call) =>
      call.method === "GET" && new URL(call.url).pathname.endsWith("/tokens")
    ).every((call) => new URL(call.url).searchParams.get("include_expired") === "true")
  );
});

test("Super Slurper accepts a bare empty list or complete success envelope and rejects ambiguous pages", async () => {
  const complete = { success: true, errors: [], result: [] };
  for (const [name, body, accepted] of [
    ["bare", [], true],
    ["wrapped", complete, true],
    ["wrapped with messages", { ...complete, messages: [] }, true],
    ["missing errors", { success: true, result: [] }, false],
    ["missing result", { success: true, errors: [] }, false],
    ["malformed result", { ...complete, result: {} }, false],
    ["failure", { ...complete, success: false }, false],
    ["provider error", { ...complete, errors: [{ code: 1000 }] }, false],
    ["notice", { ...complete, messages: [{ message: "partial" }] }, false],
    ["cursor", { ...complete, cursor: "next" }, false],
    ["more results", { ...complete, result_info: { total_count: 1 } }, false]
  ]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.slurperResponse = () => body;
    const observation = cloudflareFixtureAdapter(target, provider)
      .observe(target.cloudflare.buckets[0].logicalName, { phase: "before" });
    if (accepted) assert.equal((await observation).state, "present", name);
    else await assert.rejects(observation, /Super Slurper/, name);
    const requests = provider.calls.filter(({ url }) => new URL(url).pathname.endsWith("/slurper/jobs"));
    assert.deepEqual(requests.map(({ url }) => new URL(url).search), ["?limit=50&offset=0"], name);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), name);
  }
});

test("account-wide R2 writer inventory refuses every live writer before mutation", async () => {
  const cases = [
    {
      name: "second active Worker version",
      expected: /active Worker version has a direct R2 binding/,
      mutate(state, target) {
        const scriptName = "unrelated-r2-writer";
        state.workerScripts.set(scriptName, { id: scriptName });
        state.workerDeployments.set(scriptName, { deployments: [{
            id: "unrelated-active-deployment",
            strategy: "percentage",
            versions: [
              { percentage: 90, version_id: "unrelated-safe-version" },
              { percentage: 10, version_id: "unrelated-writer-version" }
            ]
        }] });
        state.workerVersions.set(scriptName, [
          {
            id: "unrelated-safe-version",
            resources: { bindings: [] }
          },
          {
            id: "unrelated-writer-version",
            resources: { bindings: [{
              type: "r2_bucket",
              name: "REPORTS",
              bucket_name: target.cloudflare.buckets[0].bucketName
            }] }
          }
        ]);
      }
    },
    ...["r2", "r2_data_catalog"].map((type) => ({
      name: `page-two ${type} Pipeline sink`,
      expected: /Pipeline sink writes to a reviewed staging R2 bucket/,
      mutate(state, target) {
        state.pipelineSinks.push(
          ...harmlessPipelineSinks(100),
          {
            id: `selected-${type}-sink`,
            type,
            config: {
              account_id: ACCOUNT,
              bucket: target.cloudflare.buckets[0].bucketName
            }
          }
        );
      }
    })),
    {
      name: "Super Slurper switched from bare jobs to an empty envelope",
      expected: /changed response format during pagination/,
      mutate(state) {
        state.slurperJobs.push(...harmlessSlurperJobs(50));
        state.slurperResponse = (jobs) => jobs.length ? jobs : { success: true, errors: [], result: [] };
      }
    },
    {
      name: "bare offset-page running Super Slurper target",
      expected: /active Super Slurper job has a reviewed staging R2 source or target/,
      mutate(state, target) {
        state.slurperResponse = (jobs) => jobs;
        state.slurperJobs.push(
          ...harmlessSlurperJobs(50),
          {
            id: "selected-running-slurper-target",
            status: "running",
            source: { bucket: "external-source", vendor: "s3" },
            target: { bucket: target.cloudflare.buckets[0].bucketName, vendor: "r2" }
          }
        );
      }
    },
    {
      name: "offset-page paused Super Slurper R2 source",
      expected: /active Super Slurper job has a reviewed staging R2 source or target/,
      mutate(state, target) {
        state.slurperJobs.push(
          ...harmlessSlurperJobs(50),
          {
            id: "selected-paused-slurper-source",
            status: "paused",
            source: { bucket: target.cloudflare.buckets[0].bucketName, vendor: "r2" },
            target: { bucket: "unrelated-target", vendor: "r2" }
          }
        );
      }
    },
    {
      name: "malformed active Super Slurper job without target",
      expected: /must expose one exact R2 target/,
      mutate(state) {
        state.slurperJobs.push({
          id: "malformed-active-slurper-job",
          status: "running",
          source: { bucket: "external-source", vendor: "s3" }
        });
      }
    },
    {
      name: "page-two exact-bucket account token",
      expected: /active noncanonical account-owned token/,
      mutate(state, target) {
        state.additionalAccountTokens.push(
          ...harmlessAccountTokens(47),
          {
            id: "e".repeat(32),
            name: "unapproved-exact-bucket-writer",
            policies: policy(target.cloudflare.buckets[0].bucketName, "unapproved"),
            status: "active"
          }
        );
      }
    },
    {
      name: "page-two account-wide R2 token",
      expected: /active noncanonical account-owned token/,
      mutate(state) {
        state.additionalAccountTokens.push(
          ...harmlessAccountTokens(47),
          {
            id: "e".repeat(32),
            name: "unapproved-account-wide-writer",
            policies: [{
              effect: "allow",
              permission_groups: [{
                id: R2_STORAGE_WRITE_PERMISSION_GROUP_ID
              }],
              resources: {
                [`com.cloudflare.api.account.${ACCOUNT}`]: {
                  "com.cloudflare.edge.r2.bucket.*": "*"
                }
              }
            }],
            status: "active"
          }
        );
      }
    }
  ];

  for (const testCase of cases) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    testCase.mutate(provider.state, target);
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(
      adapter.observe(target.cloudflare.buckets[0].logicalName, { phase: "before" }),
      testCase.expected,
      testCase.name
    );
    assert.equal(
      provider.calls.some((call) => call.method === "DELETE"),
      false,
      `${testCase.name} must refuse before every mutation`
    );
  }
});

test("R2 writer classification is bound to the provider permission-group directory", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  provider.state.permissionGroups = provider.state.permissionGroups.filter(
    (group) => group.name !== "Workers R2 Data Catalog Write"
  );
  const adapter = cloudflareFixtureAdapter(target, provider);

  await assert.rejects(
    adapter.observe(target.cloudflare.buckets[0].logicalName, { phase: "before" }),
    /permission-group directory omitted or changed Workers R2 Data Catalog Write/
  );
  assert.equal(
    provider.calls.some((call) => call.method === "DELETE"),
    false,
    "an incomplete provider permission directory must refuse before mutation"
  );
});

test("R2 writer checks accept directory metadata, scoped Logs names and both catalog scope orders", async () => {
  const account = "com.cloudflare.api.account";
  const bucket = "com.cloudflare.edge.r2.bucket";
  for (const scopes of [[account, bucket], [bucket, account]]) {
    const target = scannerOnlyTarget();
    const provider = fixtureProvider(target);
    const groups = provider.state.permissionGroups;
    const catalog = groups.find(({ id }) => id === R2_DATA_CATALOG_WRITE_PERMISSION_GROUP_ID);
    Object.assign(catalog, {
      description: "Manage R2 Data Catalog.\nIncludes bucket resources.",
      is_selectable: true,
      scopes
    });
    groups.push(
      { id: "3".repeat(32), name: "Logs Read", scopes: [account], category: null },
      { id: "4".repeat(32), name: "Logs Read", scopes: [`${account}.zone`], is_selectable: false },
      { id: "5".repeat(32), name: "Worker Read", scopes: ["com.cloudflare.edge.worker.script"] },
      { id: "6".repeat(32), name: "Catalog Read", scopes: ["com.cloudflare.edge.basin-catalog.object"] }
    );
    const adapter = cloudflareFixtureAdapter(target, provider);
    const { logicalName } = target.cloudflare.buckets[0];
    assert.equal((await adapter.observe(logicalName, { phase: "before" })).state, "present");
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("ambiguous permission groups and changed R2 authority refuse teardown before mutation", async () => {
  const account = "com.cloudflare.api.account";
  const bucket = "com.cloudflare.edge.r2.bucket";
  for (const [fault, mutate] of [
    ["duplicate ID", (groups) => groups.push({ ...groups[0], name: "Logs Read" })],
    ["duplicate R2 name", (groups) => groups.push({ ...groups[0], id: "7".repeat(32) })],
    ["duplicate R2 read name", (groups) => groups.push(
      { id: "8".repeat(32), name: "Workers R2 Storage Read", scopes: [account] },
      { id: "9".repeat(32), name: "Workers R2 Storage Read", scopes: [bucket] }
    )],
    ["wrong catalog ID", ([, , catalog]) => { catalog.id = "7".repeat(32); }],
    ["wrong bucket item ID", ([, item]) => { item.id = "7".repeat(32); }],
    ["missing catalog account scope", ([, , catalog]) => { catalog.scopes = [bucket]; }],
    ["extra catalog scope", ([, , catalog]) => { catalog.scopes = [account, bucket, `${account}.zone`]; }],
    ["expanded storage scope", ([storage]) => storage.scopes.push(bucket)],
    ["expanded bucket item scope", ([, item]) => item.scopes.push(account)],
    ["repeated account scope", ([, , catalog]) => catalog.scopes.push(account)],
    ["unbounded scope", (groups) => groups.push({
      id: "7".repeat(32), name: "Logs Read", scopes: ["com.cloudflare.api.*"]
    })],
    ["ambiguous selectability", ([storage]) => { storage.is_selectable = "true"; }],
    ["malformed description", ([storage]) => { storage.description = {}; }]
  ]) {
    const target = scannerOnlyTarget();
    const provider = fixtureProvider(target);
    mutate(provider.state.permissionGroups);
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(
      adapter.observe(target.cloudflare.buckets[0].logicalName, { phase: "before" }),
      /permission[- ]group/,
      fault
    );
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("a bucket-scoped Data Catalog grant is a writer even with only its permission ID", async () => {
  const target = scannerOnlyTarget();
  const provider = fixtureProvider(target);
  const bucket = target.cloudflare.buckets[0];
  const groups = provider.state.permissionGroups;
  const catalog = groups.find(({ id }) => id === R2_DATA_CATALOG_WRITE_PERMISSION_GROUP_ID);
  catalog.scopes.push("com.cloudflare.edge.r2.bucket");
  catalog.is_selectable = false;
  provider.state.additionalAccountTokens.push({
    id: "e".repeat(32),
    name: "catalog-writer",
    status: "active",
    policies: [{
      effect: "allow",
      permission_groups: [{ id: catalog.id }],
      resources: { [`com.cloudflare.edge.r2.bucket.${ACCOUNT}_default_${bucket.bucketName}`]: "*" }
    }]
  });
  const adapter = cloudflareFixtureAdapter(target, provider);
  await assert.rejects(
    adapter.observe(bucket.logicalName, { phase: "before" }),
    /active noncanonical account-owned token/
  );
  assert.ok(provider.calls.every(({ method }) => method === "GET"));
});

test("external R2 writer inventory ignores inert, historical, and foreign associations", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const scriptName = "historical-r2-binding-worker";
  provider.state.workerScripts.set(scriptName, { id: scriptName });
  provider.state.workerDeployments.set(scriptName, { deployments: [
    {
      id: "current-safe-deployment",
      strategy: "percentage",
      versions: [{ percentage: 100, version_id: "current-safe-version" }]
    },
    {
      id: "historical-writer-deployment",
      strategy: "percentage",
      versions: [{ percentage: 100, version_id: "historical-writer-version" }]
    }
  ] });
  provider.state.workerVersions.set(scriptName, [
    {
      id: "current-safe-version",
      resources: { bindings: [] }
    },
    {
      id: "historical-writer-version",
      resources: { bindings: [{
        type: "r2_bucket",
        name: "OLD_REPORTS",
        bucket_name: target.cloudflare.buckets[0].bucketName
      }] }
    }
  ]);
  provider.state.pipelineSinks.push({
    id: "foreign-account-same-name",
    type: "r2",
    config: {
      account_id: "0".repeat(32),
      bucket: target.cloudflare.buckets[0].bucketName
    }
  }, {
    id: "future-non-r2-sink",
    type: "http",
    config: { endpoint: "https://example.invalid/sink" }
  });
  provider.state.slurperJobs.push(
    {
      id: "completed-target",
      status: "completed",
      source: { bucket: "external", vendor: "s3" },
      target: { bucket: target.cloudflare.buckets[0].bucketName, vendor: "r2" }
    },
    {
      id: "aborted-source",
      status: "aborted",
      source: { bucket: target.cloudflare.buckets[0].bucketName, vendor: "r2" },
      target: { bucket: "unrelated", vendor: "r2" }
    },
    {
      id: "active-s3-same-name",
      status: "running",
      source: { bucket: target.cloudflare.buckets[0].bucketName, vendor: "s3" },
      target: { bucket: "unrelated", vendor: "r2" }
    }
  );
  provider.state.additionalAccountTokens.push(
    {
      id: "d".repeat(32),
      name: "disabled-exact-bucket-writer",
      policies: policy(target.cloudflare.buckets[0].bucketName, "disabled"),
      status: "disabled"
    },
    {
      id: "c".repeat(32),
      name: "expired-account-wide-writer",
      policies: [{
        effect: "allow",
        permission_groups: [{ id: R2_STORAGE_WRITE_PERMISSION_GROUP_ID }],
        resources: {
          [`com.cloudflare.api.account.${ACCOUNT}`]: {
            "com.cloudflare.edge.r2.bucket.*": "*"
          }
        }
      }],
      status: "expired"
    }
  );

  const adapter = cloudflareFixtureAdapter(target, provider);
  const observation = await adapter.observe(
    target.cloudflare.buckets[0].logicalName,
    { phase: "before" }
  );
  assert.equal(observation.state, "present");
  assert.equal(
    provider.calls.some((call) =>
      new URL(call.url).pathname.endsWith("/versions/historical-writer-version")
    ),
    false,
    "historical deployments must not be mistaken for active writers"
  );
});

test("each bucket gets a fresh external-writer proof immediately before object deletion", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const adapter = cloudflareFixtureAdapter(target, provider);
  const before = [];
  for (const bucket of target.cloudflare.buckets) {
    before.push(await adapter.observe(bucket.logicalName, { phase: "before" }));
  }

  // Removal order already revokes these canonical writer paths before either
  // bucket. Model that point in the ceremony without exercising unrelated
  // Worker/container teardown behavior in this focused TOCTOU regression.
  provider.state.workerScripts.clear();
  provider.state.workerDeployments.clear();
  provider.state.workerVersions.clear();
  provider.state.credentials.clear();

  await adapter.remove(target.cloudflare.buckets[0].logicalName, before[0].externalIds);
  provider.state.pipelineSinks.push({
    id: "writer-created-between-bucket-deletes",
    type: "r2",
    config: {
      account_id: ACCOUNT,
      bucket: target.cloudflare.buckets[1].bucketName
    }
  });
  const secondBucketObjectDeletePrefix =
    `/r2/buckets/${target.cloudflare.buckets[1].bucketName}/objects/`;
  await assert.rejects(
    adapter.remove(target.cloudflare.buckets[1].logicalName, before[1].externalIds),
    /Pipeline sink writes to a reviewed staging R2 bucket/
  );
  assert.equal(
    provider.calls.some((call) =>
      call.method === "DELETE" && new URL(call.url).pathname.includes(secondBucketObjectDeletePrefix)
    ),
    false,
    "the fresh bucket-two proof must run before its first object DELETE"
  );
  assert.equal(
    provider.calls.filter((call) =>
      call.method === "GET" && new URL(call.url).pathname.endsWith("/workers/scripts")
    ).length,
    3,
    "one shared initial proof and one fresh proof per bucket are required"
  );
});

test("Worker deletion is non-force and refuses external dependents before mutation", async () => {
  for (const timing of ["initial", "pre-delete"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    const logicalName = target.cloudflare.workers[0].logicalName;
    let before;
    if (timing === "pre-delete") {
      before = await adapter.observe(logicalName, { phase: "before" });
      provider.state.classicWorkerRoutes = [];
    }
    provider.state.externalWorkerReferences.push({ service: "unreviewed-production-worker" });
    if (timing === "initial") {
      await assert.rejects(
        adapter.observe(logicalName, { phase: "before" }),
        /external Worker or Pages service binding/
      );
    } else {
      await assert.rejects(
        adapter.remove(logicalName, before.externalIds),
        /external Worker or Pages service binding/
      );
    }
    assert.equal(
      provider.calls.some((call) =>
        call.method === "DELETE" && new URL(call.url).pathname.includes("/workers/scripts/")
      ),
      false
    );
  }
});

test("an additional same-script Durable Object class is refused in the initial inventory without mutation", async () => {
  for (const surface of ["namespace-list", "attachment-graph"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const worker = target.cloudflare.workers[0];
    if (surface === "namespace-list") {
      provider.state.durableObjects.set("do-unreviewed-class", {
        id: "do-unreviewed-class",
        class: "UnreviewedContainer",
        script: worker.scriptName
      });
    } else {
      provider.state.workerGraphs.get(worker.workerId).references.durable_objects.push({
        worker_id: worker.workerId,
        worker_name: worker.scriptName,
        namespace_id: "do-unreviewed-class",
        namespace_name: "UnreviewedContainer"
      });
    }
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    await assert.rejects(
      adapter.observe(worker.logicalName, { phase: "before" }),
      surface === "namespace-list"
        ? /Durable Object namespace inventory is not exact|must expose the exact reviewed class/
        : /only its exact reviewed Durable Object namespace/
    );
    assert.equal(
      provider.calls.some((call) => call.method !== "GET"),
      false,
      `${surface} must fail with a read-only transcript`
    );
  }
});

test("the scanner's named Durable Object reference must agree with its binding, attachment graph and namespace inventory", async () => {
  for (const [fault, mutate] of [
    ["service", ([ref]) => { ref.service = "other-worker"; }],
    ["environment", ([ref]) => { ref.environment = "preview"; }],
    ["binding", ([ref]) => { ref.name = "OTHER"; }],
    ["namespace id", ([ref]) => { ref.durable_object_namespace_id = "other-id"; }],
    ["namespace name", ([ref]) => { ref.durable_object_namespace_name = "other-name"; }],
    ["class alias", ([ref]) => { ref.durable_object_namespace_name = "ScannerContainer"; }],
    ["missing id", ([ref]) => { delete ref.durable_object_namespace_id; }],
    ["duplicate reference", (refs) => { refs.push({ ...refs[0] }); }],
    ["attachment name", (_, edge) => { edge.namespace_name = "another-namespace"; }],
    ["inventory name", (_, edge, namespace) => { namespace.name = "another-namespace"; }]
  ]) {
    const target = scannerOnlyTarget();
    const provider = fixtureProvider(target, { compactComputePages: true });
    const worker = target.cloudflare.workers[0];
    const name = `${worker.scriptName}_${worker.durableObjectClassName}`;
    const edge = provider.state.workerGraphs.get(worker.workerId).references.durable_objects[0];
    const namespace = provider.state.durableObjects.get(worker.durableObjectNamespaceId);
    edge.namespace_name = name;
    namespace.name = name;
    const refs = [{
      service: worker.scriptName,
      environment: "production",
      name: worker.durableObjectBindingName,
      durable_object_namespace_id: worker.durableObjectNamespaceId,
      durable_object_namespace_name: name
    }];
    const adapter = cloudflareFixtureAdapter(target, {
      async fetch(input, init) {
        const response = await provider.fetch(input, init);
        if (new URL(input).pathname !== `/client/v4/accounts/${ACCOUNT}/workers/scripts/${worker.scriptName}/references`) {
          return response;
        }
        const body = await fixtureResponseJson(response);
        body.result.durable_objects = refs;
        return Response.json(body);
      }
    });
    const before = await adapter.observe(worker.logicalName, { phase: "before" });
    assert.equal(before.state, "present");
    provider.state.classicWorkerRoutes = [];
    mutate(refs, edge, namespace);
    await assert.rejects(adapter.remove(worker.logicalName, before.externalIds),
      /Durable Object|namespace|reference/i, fault);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("the Worker Beta graph refuses legacy Durable Object aliases without mutation", async () => {
  for (const alias of ["class_name", "namespace-id-alias"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const worker = target.cloudflare.workers[0];
    const reference = provider.state.workerGraphs
      .get(worker.workerId).references.durable_objects[0];
    if (alias === "class_name") {
      reference.class_name = reference.namespace_name;
      delete reference.namespace_name;
    } else {
      reference.id = reference.namespace_id;
      delete reference.namespace_id;
    }
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(
      adapter.observe(worker.logicalName, { phase: "before" }),
      /only its exact reviewed Durable Object namespace/
    );
    assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
  }
});

test("the Worker Beta graph may omit a self Durable Object edge when the namespace inventory is exact", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const worker = target.cloudflare.workers[0];
  provider.state.workerGraphs.get(worker.workerId).references.durable_objects = [];
  assert.equal(
    (await cloudflareFixtureAdapter(target, provider)
      .observe(worker.logicalName, { phase: "before" })).state,
    "present"
  );
  assert.equal(provider.calls.some((call) => call.method !== "GET"), false);

  const attachedTarget = targetManifest();
  const attachedWorker = attachedTarget.cloudflare.workers[0];
  const attachedProvider = fixtureProvider(attachedTarget);
  attachedProvider.state.workerScriptSettings.get(attachedWorker.scriptName)
    .tail_consumers = [{ service: "downstream-tail-consumer" }];
  await assert.rejects(
    cloudflareFixtureAdapter(attachedTarget, attachedProvider)
      .observe(attachedWorker.logicalName, { phase: "before" }),
    /tail_consumers must be null, omitted, or empty before Worker deletion/
  );
  assert.equal(attachedProvider.calls.some((call) => call.method !== "GET"), false);
});

test("secret Worker bindings accept exact documented shapes and refuse hidden fields before mutation", async () => {
  assert.deepEqual(
    normalizeStagingTeardownWorkerBindings([
      { name: "EXACT_SECRET_TEXT", type: "secret_text" },
      { name: "EXACT_SECRET_KEY", type: "secret_key" }
    ], "exact secret bindings"),
    [
      { name: "EXACT_SECRET_KEY", type: "secret_key" },
      { name: "EXACT_SECRET_TEXT", type: "secret_text" }
    ]
  );

  const target = targetManifest();
  const provider = fixtureProvider(target);
  const worker = target.cloudflare.workers[0];
  provider.state.workerVersionSettings.get(worker.scriptName).bindings
    .find((binding) => binding.type === "secret_text").text = "unreviewed-provider-field";
  const adapter = cloudflareFixtureAdapter(target, provider);
  await assert.rejects(
    adapter.observe(worker.logicalName, { phase: "before" }),
    /secret_text binding must contain exactly name and type/
  );
  assert.equal(provider.calls.some((call) => call.method !== "GET"), false);

  const dependentTarget = targetManifest();
  const dependentWorker = dependentTarget.cloudflare.workers[0];
  const dependentProvider = fixtureProvider(dependentTarget);
  dependentProvider.state.workerScriptSettings.get(dependentWorker.scriptName)
    .tail_consumers = [{ service: "external-consumer", environment: "production" }];
  await assert.rejects(
    cloudflareFixtureAdapter(dependentTarget, dependentProvider)
      .observe(dependentWorker.logicalName, { phase: "before" }),
    /tail_consumers must be null, omitted, or empty/
  );
  assert.equal(dependentProvider.calls.some((call) => call.method !== "GET"), false);
});

test("documented null Worker script-setting collections normalize to sealed empty defaults", async () => {
  assert.deepEqual(
    normalizeStagingTeardownWorkerScriptSettings({
      tags: null,
      tail_consumers: null
    }, "null Worker script settings"),
    { logpush: false, tags: [], tail_consumers: [] }
  );

  const target = targetManifest();
  const worker = target.cloudflare.workers[0];
  const provider = fixtureProvider(target);
  const scriptSettings = provider.state.workerScriptSettings.get(worker.scriptName);
  delete scriptSettings.logpush;
  scriptSettings.tags = null;
  scriptSettings.tail_consumers = null;
  worker.scriptSettingsSha256 = sha256Bytes(serializeCanonicalEvidence({
    logpush: false,
    observability: structuredClone(scriptSettings.observability),
    tags: [],
    tail_consumers: []
  }));
  assert.equal(
    (await cloudflareFixtureAdapter(target, provider)
      .observe(worker.logicalName, { phase: "before" })).state,
    "present"
  );
  assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
});

test("Worker ingress inventory covers internal Zones, Email Routing, routes, and Builds with separate deploy-hook access", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  const worker = target.cloudflare.workers[0];
  const observation = await adapter.observe(worker.logicalName, { phase: "before" });
  assert.equal(
    observation.evidence.bytes.includes("SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULT_TOKEN"),
    false,
    "public evidence must contain only a digest of the selected projection facts"
  );

  const internalZoneId = "d".repeat(32);
  const getPaths = provider.calls
    .filter((call) => call.method === "GET")
    .map((call) => new URL(call.url).pathname);
  assert.ok(getPaths.includes("/client/v4/zones"));
  assert.ok(getPaths.includes(`/client/v4/zones/${internalZoneId}/email/routing/rules`));
  assert.ok(getPaths.includes(`/client/v4/zones/${internalZoneId}/email/routing/rules/catch_all`));
  assert.ok(getPaths.includes(`/client/v4/zones/${internalZoneId}/workers/routes`));
  assert.ok(getPaths.includes(
    `/client/v4/accounts/${ACCOUNT}/builds/workers/${worker.workerId}/triggers`
  ));
  assert.ok(getPaths.includes(
    `/client/v4/accounts/${ACCOUNT}/builds/workers/${worker.scriptName}/deploy_hooks`
  ));
  assert.equal(
    getPaths.some((path) => path.includes(`/accounts/${ACCOUNT}/email/routing/rules`)),
    false,
    "Email Routing proof must use documented per-Zone bearer-token endpoints"
  );
  assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
});

function scannerVersionInventory(count, changePage = () => {}) {
  const target = scannerOnlyTarget();
  const worker = target.cloudflare.workers[0];
  const provider = fixtureProvider(target, { compactComputePages: true });
  const versions = provider.state.workerVersions.get(worker.scriptName);
  const deployments = provider.state.workerDeployments.get(worker.scriptName);
  const identities = Array.from({ length: count }, (_, i) => ({
    id: `version-${count - i}`, number: count - i
  }));
  provider.state.workerVersions.set(worker.scriptName, identities.map((identity) => ({
    ...versions[0], ...identity
  })));
  worker.versionState = identities.map((identity) => ({ ...worker.versionState[0], ...identity }));
  deployments.deployments[0].versions = [{ version_id: identities[0].id, percentage: 100 }];
  worker.deploymentsSha256 = sha256Bytes(serializeCanonicalEvidence(deployments));
  const pages = [];
  const wrap = (fetch) => async (input, init) => {
    const response = await fetch(input, init);
    if (new URL(input).pathname !== `/client/v4/accounts/${ACCOUNT}/workers/scripts/${worker.scriptName}/versions`) {
      return response;
    }
    const body = await fixtureResponseJson(response);
    pages.push(body.result_info.page);
    body.errors = null;
    body.messages = [];
    delete body.result_info.total_pages;
    changePage(body);
    return Response.json(body);
  };
  const capture = () => captureFixtureTarget(target, { captureFetch: wrap(provider.captureFetch) });
  const adapter = cloudflareFixtureAdapter(target, { fetch: wrap(provider.fetch) });
  const observe = () => adapter.observe(worker.logicalName, { phase: "before" });
  return { target, provider, pages, capture, observe };
}

test("scanner version capture and hosted inventory derive pages from total_count with null errors", async () => {
  for (const count of [1, 11]) {
    const { target, provider, pages, capture, observe } = scannerVersionInventory(count);
    assert.deepEqual((await capture()).captured.manifest, target);
    assert.equal((await observe()).state, "present");
    assert.deepEqual(pages, count === 1 ? [1, 1] : [1, 2, 1, 2]);
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("scanner version capture and hosted inventory refuse errors, incomplete pages and ambiguous continuations", async () => {
  for (const [fault, mutate] of [
    ["provider failure", (body) => { body.success = false; }],
    ["reported error", (body) => { body.errors = [{ code: 10003 }]; }],
    ["missing total", (body) => { delete body.result_info.total_count; }],
    ["wrong page count", (body) => { body.result_info.total_pages = 1; }],
    ["changed total", (body) => { body.result_info.total_count++; }],
    ["wrong item count", (body) => { body.result_info.count = 0; }],
    ["missing item", (body) => { body.result.items.pop(); body.result_info.count = 0; }],
    ["repeated version", (body) => { body.result.items[0].id = "version-11"; }],
    ["unconsumed cursor", (body) => { body.result_info.cursor = "more"; }],
    ["envelope continuation", (body) => { body.next_page_token = "more"; }],
    ["items continuation", (body) => { body.result.cursor = "more"; }]
  ]) {
    const { provider, pages, capture, observe } = scannerVersionInventory(11, (body) => {
      if (body.result_info.page === 2) mutate(body);
    });
    await assert.rejects(capture(), /Worker versions/i, fault);
    await assert.rejects(observe(), /Worker versions/i, fault);
    assert.deepEqual(pages, [1, 2, 1, 2], fault);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("the sealed Worker projection is compared again immediately before deletion", async () => {
  for (const [surface, mutate, pattern] of [
    [
      "script-tag",
      (state, worker) => {
        state.workerScripts.get(worker.scriptName).tag = "replaced";
      },
      /script-list tag does not match/
    ],
    [
      "script-list",
      (state, worker) => {
        state.workerScripts.get(worker.scriptName).etag = "1".repeat(64);
      },
      /script-list ETag does not match/
    ],
    [
      "version-settings",
      (state, worker) => {
        state.workerVersionSettings.get(worker.scriptName)
          .bindings.find((binding) => binding.type === "plain_text").text = "0";
      },
      /version settings digest does not match/
    ],
    [
      "script-settings",
      (state, worker) => {
        state.workerScriptSettings.get(worker.scriptName).observability.enabled = true;
      },
      /script-level settings digest does not match/
    ],
    [
      "secret-name",
      (state, worker) => {
        state.workerSecrets.get(worker.scriptName).push({
          name: "UNREVIEWED_SECRET",
          type: "secret_text"
        });
      },
      /secret-name set does not match/
    ],
    [
      "version-resource",
      (state, worker) => {
        state.workerVersions.get(worker.scriptName)[0].resources.script.etag = "2".repeat(64);
      },
      /complete Worker version state does not match/
    ],
    [
      "deployment",
      (state, worker) => {
        const versions = state.workerDeployments.get(worker.scriptName).deployments[0].versions;
        versions[0].percentage = 50;
        versions[1].percentage = 50;
      },
      /Worker deployments digest does not match/
    ]
  ]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    const worker = target.cloudflare.workers[0];
    const before = await adapter.observe(worker.logicalName, { phase: "before" });
    provider.state.classicWorkerRoutes = [];
    mutate(provider.state, worker);
    await assert.rejects(adapter.remove(worker.logicalName, before.externalIds), pattern);
    assert.equal(
      provider.calls.some((call) => call.method === "DELETE"),
      false,
      `${surface} drift must refuse before every destructive request`
    );
  }
});

function emailRuleInventory(count, changePage = () => {}) {
  const target = scannerOnlyTarget();
  const provider = fixtureProvider(target);
  const worker = target.cloudflare.workers[0];
  const rules = provider.state.emailRulesByZone.get(target.cloudflare.zoneId);
  for (let index = 0; index < count; index++) {
    rules.push({
      id: `rule-${index}`,
      enabled: true,
      matchers: [{ type: "literal", field: "to", value: `mail-${index}@example.test` }],
      actions: [{ type: "drop" }],
      source: "api"
    });
  }
  const pages = [];
  const adapter = cloudflareFixtureAdapter(target, {
    async fetch(input, init) {
      const response = await provider.fetch(input, init);
      if (new URL(input).pathname !== `/client/v4/zones/${target.cloudflare.zoneId}/email/routing/rules`) {
        return response;
      }
      const body = await fixtureResponseJson(response);
      pages.push(body.result_info.page);
      delete body.result_info.total_pages;
      changePage(body);
      return Response.json(body);
    }
  });
  const observe = () => adapter.observe(worker.logicalName, { phase: "before" });
  return { adapter, observe, pages, provider, rules, worker };
}

test("Email Routing inventory derives all required pages from total_count without total_pages", async () => {
  for (const count of [0, 1, 50, 51, 100]) {
    const { observe, pages, provider } = emailRuleInventory(count);
    assert.equal((await observe()).state, "present");
    assert.deepEqual(pages, count > 50 ? [1, 2] : [1], `${count} rules`);
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("a second-page Email Routing target blocks initial inventory and the fresh pre-delete check", async () => {
  for (const timing of ["initial", "pre-delete"]) {
    const { adapter, observe, pages, provider, rules, worker } = emailRuleInventory(51);
    const before = timing === "pre-delete" ? await observe() : null;
    if (before) provider.state.classicWorkerRoutes = [];
    rules[50].actions = [{ type: "worker", value: [worker.scriptName] }];
    await assert.rejects(
      before ? adapter.remove(worker.logicalName, before.externalIds) : observe(),
      /Email Routing rule targets a protected staging Worker/
    );
    assert.deepEqual(pages, before ? [1, 2, 1, 2] : [1, 2]);
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("Email Routing inventory refuses incomplete or contradictory pages before mutation", async () => {
  for (const [fault, mutate] of [
    ["missing total", (body) => { delete body.result_info.total_count; }],
    ["inconsistent page total", (body) => { body.result_info.total_pages = 1; }],
    ["changed total", (body) => { body.result_info.total_count++; }],
    ["unknown field", (body) => { body.result_info.unknown = 1; }],
    ["unconsumed cursor", (body) => { body.result_info.cursor = "more"; }],
    ["unconsumed token", (body) => { body.next_page_token = "more"; }],
    ["repeated identity", (body) => { body.result[0].id = "rule-0"; }],
    ["incomplete page", (body) => { body.result.pop(); body.result_info.count = 0; }]
  ]) {
    const { observe, pages, provider } = emailRuleInventory(51, (body) => {
      if (body.result_info.page === 2) mutate(body);
    });
    await assert.rejects(observe(), /Email Routing rules/, fault);
    assert.deepEqual(pages, [1, 2], fault);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("ordinary Email Routing rules and catch-alls targeting either staging Worker refuse the initial inventory without mutation", async () => {
  for (const [surface, mutate, pattern] of [
    [
      "ordinary-rule",
      (state, manifest) => state.emailRulesByZone.get(manifest.cloudflare.zoneId).push({
        id: "worker-email-rule",
        enabled: true,
        matchers: [{ type: "literal", field: "to", value: "staging@example.test" }],
        actions: [{ type: "worker", value: [manifest.cloudflare.workers[1].scriptName] }],
        source: "api"
      }),
      /Email Routing rule targets a protected staging Worker/
    ],
    [
      "catch-all",
      (state, manifest) => {
        state.emailCatchAllByZone.get("d".repeat(32)).actions = [{
          type: "worker",
          value: [manifest.cloudflare.workers[0].scriptName]
        }];
      },
      /Email Routing catch-all targets a protected staging Worker/
    ]
  ]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    mutate(provider.state, target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    await assert.rejects(
      adapter.observe(target.cloudflare.workers[0].logicalName, { phase: "before" }),
      pattern
    );
    assert.equal(
      provider.calls.some((call) => call.method !== "GET"),
      false,
      `${surface} must refuse with a read-only transcript`
    );
  }
});

test("Email Routing rules and catch-alls are re-enumerated immediately before Worker deletion", async () => {
  for (const [surface, mutate, pattern] of [
    [
      "ordinary-rule",
      (state, manifest) => state.emailRulesByZone.get(manifest.cloudflare.zoneId).push({
        id: "late-worker-email-rule",
        enabled: false,
        matchers: [{ type: "literal", field: "to", value: "late@example.test" }],
        actions: [{ type: "worker", value: [manifest.cloudflare.workers[0].scriptName] }],
        source: "wrangler"
      }),
      /Email Routing rule targets a protected staging Worker/
    ],
    [
      "catch-all",
      (state, manifest) => {
        state.emailCatchAllByZone.get("d".repeat(32)).actions = [{
          type: "worker",
          value: [manifest.cloudflare.workers[1].scriptName]
        }];
      },
      /Email Routing catch-all targets a protected staging Worker/
    ]
  ]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    const worker = target.cloudflare.workers[0];
    const before = await adapter.observe(worker.logicalName, { phase: "before" });
    provider.state.classicWorkerRoutes = [];
    mutate(provider.state, target);
    await assert.rejects(adapter.remove(worker.logicalName, before.externalIds), pattern);
    assert.equal(
      provider.calls.some((call) => call.method === "DELETE"),
      false,
      `${surface} drift must be caught before every destructive request`
    );
  }
});

test("Worker Builds attachments or denied deploy-hook reads stop initial and immediate pre-delete inventories", async () => {
  for (const [mutate, pattern] of [
    [(state) => state.workerBuildTriggers.push({ trigger_uuid: "unexpected-trigger" }), /Worker Builds trigger/],
    [(state) => state.workerBuildDeployHooks.push({ deploy_hook_uuid: "unexpected-deploy-hook" }), /Worker Builds deploy-hook/],
    [(state) => { state.denyDeployHooks = true; }, /returned HTTP 403/]
  ]) {
    for (const timing of ["initial", "pre-delete"]) {
      const target = targetManifest();
      const provider = fixtureProvider(target);
      const adapter = cloudflareFixtureAdapter(target, provider);
      const worker = target.cloudflare.workers[0];
      let before;
      if (timing === "pre-delete") {
        before = await adapter.observe(worker.logicalName, { phase: "before" });
        provider.state.classicWorkerRoutes = [];
      }
      mutate(provider.state);
      if (timing === "initial") {
        await assert.rejects(adapter.observe(worker.logicalName, { phase: "before" }), pattern);
      } else {
        await assert.rejects(adapter.remove(worker.logicalName, before.externalIds), pattern);
      }
      assert.ok(provider.calls.every(({ method }) => method === "GET"));
    }
  }
});

test("the scanner accepts Cloudflare's empty deploy-hook list without pagination metadata", async () => {
  const target = targetManifest();
  const worker = target.cloudflare.workers[0];
  const provider = fixtureProvider(target);
  let hookReads = 0;
  const adapter = cloudflareFixtureAdapter(target, {
    async fetch(input, init) {
      const response = await provider.fetch(input, init);
      if (!new URL(input).pathname.endsWith("/deploy_hooks")) return response;
      hookReads++;
      const body = await fixtureResponseJson(response);
      assert.deepEqual(body.result, []);
      return Response.json({ success: true, errors: [], messages: [], result: [] });
    }
  });
  assert.equal((await adapter.observe(worker.logicalName, { phase: "before" })).state, "present");
  assert.equal(hookReads, 1);
  assert.ok(provider.calls.every(({ method }) => method === "GET"));
});

test("incomplete Worker inventories cannot authorize deletion even when the first page appears empty", async () => {
  for (const endpoint of ["deploy_hooks", "triggers", "scripts-search", "scripts"]) {
    for (const timing of ["initial", "pre-delete"]) {
      for (const mutate of [
        (body) => { body.cursor = "next"; },
        (body) => { body.result_info = { cursor: "next" }; },
        (body) => { body.result_info = { ...body.result_info, page: 2, per_page: 50 }; },
        (body) => { body.result_info = { ...body.result_info, total_count: 2 }; },
        (body) => { body.messages = [{ message: "partial result" }]; }
      ]) {
        const target = targetManifest();
        const provider = fixtureProvider(target);
        const worker = target.cloudflare.workers[0];
        let intercept = timing === "initial";
        const adapter = cloudflareFixtureAdapter(target, {
          async fetch(input, init) {
            const response = await provider.fetch(input, init);
            if (!intercept || !new URL(input).pathname.endsWith("/" + endpoint)) return response;
            const body = await fixtureResponseJson(response);
            mutate(body);
            return Response.json(body);
          }
        });
        const observe = () => adapter.observe(worker.logicalName, { phase: "before" });
        const pattern = /must contain exactly|must contain no provider notices|must be unpaginated|result_info must/;
        if (timing === "initial") {
          await assert.rejects(observe(), pattern);
        } else {
          const before = await observe();
          provider.state.classicWorkerRoutes = [];
          intercept = true;
          await assert.rejects(adapter.remove(worker.logicalName, before.externalIds), pattern);
        }
        assert.ok(provider.calls.every(({ method }) => method === "GET"));
      }
    }
  }
});

test("queued and running Worker Builds refuse initial and immediate pre-delete inventories", async () => {
  for (const [timing, status] of [["initial", "queued"], ["pre-delete", "running"]]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const adapter = cloudflareFixtureAdapter(target, provider);
    const worker = target.cloudflare.workers[0];
    let before;
    if (timing === "pre-delete") {
      before = await adapter.observe(worker.logicalName, { phase: "before" });
      provider.state.classicWorkerRoutes = [];
    }
    provider.state.workerBuildExecutions.get(worker.workerId).push({
      build_uuid: timing === "initial"
        ? "00000000-0000-4000-8000-000000000001"
        : "00000000-0000-4000-8000-000000000002",
      status
    });
    if (timing === "initial") {
      await assert.rejects(
        adapter.observe(worker.logicalName, { phase: "before" }),
        /queued, initializing, or running Worker Build/
      );
    } else {
      await assert.rejects(
        adapter.remove(worker.logicalName, before.externalIds),
        /queued, initializing, or running Worker Build/
      );
    }
    assert.equal(
      provider.calls.some((call) => call.method !== "GET"),
      false,
      `${timing} Worker Build refusal must remain read-only`
    );
  }
});

test("Worker Builds execution inventory is strictly shaped and completely paginated", async () => {
  for (const mode of ["second-page", "invalid-status"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const worker = target.cloudflare.workers[0];
    const executions = provider.state.workerBuildExecutions.get(worker.workerId);
    executions.push(...Array.from({ length: mode === "second-page" ? 201 : 1 }, (_, index) => ({
      build_uuid: `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
      status: mode === "invalid-status" ? "unknown" : "stopped"
    })));
    if (mode === "second-page") {
      worker.stoppedBuildsSha256 = sha256Bytes(serializeCanonicalEvidence(
        executions.map((build) => ({
          buildOutcome: build.build_outcome ?? null,
          id: build.build_uuid,
          status: build.status
        })).sort((left, right) => compareStagingTeardownCodeUnits(left.id, right.id))
      ));
    }
    const adapter = cloudflareFixtureAdapter(target, provider);
    if (mode === "second-page") {
      const observation = await adapter.observe(worker.logicalName, { phase: "before" });
      assert.equal(observation.state, "present");
      assert.equal(
        provider.calls.some((call) => {
          const url = new URL(call.url);
          return url.pathname.endsWith(`/builds/workers/${worker.workerId}/builds`) &&
            url.searchParams.get("page") === "2";
        }),
        true
      );
    } else {
      await assert.rejects(
        adapter.observe(worker.logicalName, { phase: "before" }),
        /must be one documented Worker Builds status/
      );
      assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
    }
  }
});

test("a build deployment between quiescence and projection is refused before mutation", async () => {
  const target = targetManifest();
  const worker = target.cloudflare.workers[0];
  const provider = fixtureProvider(target);
  let buildReads = 0;
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: async (input, init) => {
      const response = await provider.fetch(input, init);
      const url = input instanceof URL ? input : new URL(input);
      if (
        url.pathname.endsWith(`/builds/workers/${worker.workerId}/builds`) &&
        ++buildReads === 1
      ) {
        provider.state.workerScripts.get(worker.scriptName).etag = "9".repeat(64);
      }
      return response;
    },
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });

  await assert.rejects(
    adapter.observe(worker.logicalName, { phase: "before" }),
    /script-list ETag does not match/
  );
  assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
});

test("Worker-build Event Subscriptions refuse initial and immediate pre-delete inventories without mutation", async () => {
  for (const timing of ["initial", "pre-delete"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    const worker = target.cloudflare.workers[0];
    let before;
    if (timing === "pre-delete") {
      before = await adapter.observe(worker.logicalName, { phase: "before" });
      provider.state.classicWorkerRoutes = [];
    }
    provider.state.eventSubscriptions.push({
      id: timing === "initial" ? "protected-initial" : "protected-predelete",
      source: {
        type: "workersBuilds.worker",
        worker_name: target.cloudflare.workers[1].scriptName
      }
    });
    if (timing === "initial") {
      await assert.rejects(
        adapter.observe(worker.logicalName, { phase: "before" }),
        /Event Subscription targets a protected staging Worker/
      );
    } else {
      await assert.rejects(
        adapter.remove(worker.logicalName, before.externalIds),
        /Event Subscription targets a protected staging Worker/
      );
    }
    assert.equal(
      provider.calls.some((call) => call.method !== "GET"),
      false,
      `${timing} Event Subscription refusal must remain read-only`
    );
  }
});

test("Event Subscription inventory retrieves its complete bounded second page", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  provider.state.eventSubscriptions.push(...Array.from({ length: 101 }, (_, index) => ({
    id: `unrelated-${index}`,
    source: { type: "images" }
  })));
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  await adapter.observe(target.cloudflare.workers[0].logicalName, { phase: "before" });
  assert.equal(
    provider.calls.filter((call) =>
      call.method === "GET" &&
        new URL(call.url).pathname.endsWith("/event_subscriptions/subscriptions")
    ).length,
    2
  );
  assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
});

test("current unrelated Event Subscription source shapes do not block Worker teardown proof", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  provider.state.eventSubscriptions.push(
    { id: "source-access", source: { type: "access" } },
    { id: "source-artifacts", source: { type: "artifacts" } },
    {
      id: "source-artifacts-repo",
      source: { type: "artifacts.repo", namespace: "example", repo_name: "repo" }
    },
    {
      id: "source-email",
      source: { type: "email.sending", zone_id: ZONE, domain: "example.org" }
    },
    {
      id: "source-slurper-job",
      source: { type: "superSlurper.job", job_id: "migration-job" }
    }
  );
  const observation = await cloudflareFixtureAdapter(target, provider).observe(
    target.cloudflare.workers[0].logicalName,
    { phase: "before" }
  );
  assert.equal(observation.state, "present");
  assert.equal(provider.calls.some((call) => call.method !== "GET"), false);

  provider.state.eventSubscriptions.push({
    id: "source-unknown",
    source: { type: "future.unknown" }
  });
  await assert.rejects(
    cloudflareFixtureAdapter(target, provider).observe(
      target.cloudflare.workers[0].logicalName,
      { phase: "before" }
    ),
    /source.type is unsupported/
  );
});

test("multi-target Email Routing Worker actions inspect every bounded target before mutation", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  provider.state.emailRulesByZone.get(target.cloudflare.zoneId).push({
    id: "ambiguous-worker-email-rule",
    enabled: true,
    matchers: [{ type: "literal", field: "to", value: "ambiguous@example.test" }],
    actions: [{
      type: "worker",
      value: ["unrelated-worker", target.cloudflare.workers[0].scriptName]
    }],
    source: "api"
  });
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  await assert.rejects(
    adapter.observe(target.cloudflare.workers[0].logicalName, { phase: "before" }),
    /Email Routing rule targets a protected staging Worker/
  );
  assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
});

test("Worker deletion refuses attached domains, queues, classic routes, cron, and workers.dev ingress", async () => {
  for (const [surface, mutate, pattern] of [
    [
      "domain",
      (state, manifest) => {
        const worker = manifest.cloudflare.workers[0];
        state.domains.set("unexpected-domain", {
          id: "unexpected-domain",
          hostname: "unexpected.example",
          service: worker.scriptName,
          cert_id: "unexpected-domain-cert",
          zone_id: manifest.cloudflare.zoneId,
          zone_name: "example"
        });
      },
      /attached custom domain/
    ],
    [
      "queue",
      (state, manifest) => {
        const worker = manifest.cloudflare.workers[0];
        state.workerGraphs.get(worker.workerId).references.queues.push({
          queue_consumer_id: "unexpected-consumer",
          queue_id: "unexpected-queue",
          queue_name: "unexpected-queue"
        });
      },
      /attached domain, queue, Worker, or dispatch-namespace reference/
    ],
    [
      "route",
      (state, manifest) => state.classicWorkerRoutes.push({
        id: "4".repeat(32),
        zoneId: "d".repeat(32),
        pattern: "unexpected.staging.internal/*",
        script: manifest.cloudflare.workers[0].scriptName
      }),
      /attached classic route/
    ],
    [
      "schedule",
      (state) => state.cronSchedules.push({ cron: "*/5 * * * *" }),
      /attached cron schedule/
    ],
    [
      "workers-dev",
      (state) => { state.workersDevEnabled = true; },
      /workers.dev or preview ingress enabled/
    ]
  ]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const worker = target.cloudflare.workers[0];
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    const before = await adapter.observe(worker.logicalName, { phase: "before" });
    provider.state.classicWorkerRoutes = [];
    mutate(provider.state, target);
    await assert.rejects(adapter.remove(worker.logicalName, before.externalIds), pattern);
    assert.equal(
      provider.calls.some((call) =>
        call.method === "DELETE" && new URL(call.url).pathname.includes("/workers/scripts/")
      ),
      false,
      `${surface} must refuse before Worker DELETE`
    );
  }
});

test("every Worker-domain row is strictly projected before filtering", async () => {
  for (const missingField of ["hostname", "service"]) {
    const target = targetManifest();
    const worker = target.cloudflare.workers[0];
    const provider = fixtureProvider(target);
    const malformed = {
      id: `malformed-domain-${missingField}`,
      cert_id: `malformed-cert-${missingField}`,
      hostname: `unrelated-${missingField}.example.org`,
      service: "unrelated-worker",
      zone_id: ZONE,
      zone_name: "example.org"
    };
    delete malformed[missingField];
    provider.state.domains.set(malformed.id, malformed);
    await assert.rejects(
      cloudflareFixtureAdapter(target, provider).observe(worker.logicalName, { phase: "before" }),
      new RegExp(`account Worker domain .*\\.${missingField}`)
    );
    assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
  }
});

test("maximum allowed GitHub pagination still completes post-delete absence proof", async () => {
  const target = targetManifest();
  const unrelated = Array.from({ length: 999 }, (_, index) => ({
    id: 10_000 + index,
    name: `unrelated-${index}`,
    busy: false,
    status: "offline",
    labels: []
  }));
  let runner = {
    id: target.github.runner.id,
    name: target.github.runner.name,
    busy: false,
    status: "offline",
    labels: target.github.runner.labels.map((name) => ({ name }))
  };
  let requests = 0;
  const adapter = createGithubStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    apiBaseUrl: "https://api.github.test",
    persistRaw: async () => undefined,
    fetchImpl: async (input, init) => {
      requests += 1;
      const url = input instanceof URL ? input : new URL(input);
      if (init.method === "DELETE") {
        runner = null;
        return new Response(null, { status: 204 });
      }
      const values = runner === null ? unrelated : [...unrelated, runner];
      const page = Number(url.searchParams.get("page"));
      return new Response(JSON.stringify({
        total_count: values.length,
        runners: values.slice((page - 1) * 100, page * 100)
      }), { headers: { "content-type": "application/json" } });
    }
  });
  const before = await adapter.observe(target.github.runner.logicalName, { phase: "before" });
  await adapter.remove(target.github.runner.logicalName, before.externalIds);
  const after = await adapter.observe(target.github.runner.logicalName, { phase: "after" });
  assert.equal(after.state, "absent");
  assert.equal(requests, 31);
});

test("absent-target GitHub runner pagination refuses duplicate and malformed rows without mutation", async () => {
  const validRunner = (id, name) => ({
    id,
    name,
    status: "offline",
    busy: false,
    labels: [{ id: id + 1_000, name: "self-hosted", type: "read-only" }]
  });
  for (const mode of [
    "duplicate-id", "duplicate-name", "missing-id", "malformed-label", "over-total"
  ]) {
    const target = targetManifest();
    target.github.runner.expectedPresent = false;
    target.github.runner.id = null;
    validateStagingTeardownTargetManifest(target, COMMIT);
    let runners;
    let totalCount;
    if (mode === "duplicate-id") {
      runners = [validRunner(101, "unrelated-a"), validRunner(101, "unrelated-b")];
      totalCount = 2;
    } else if (mode === "duplicate-name") {
      runners = [validRunner(101, "unrelated-a"), validRunner(102, "unrelated-a")];
      totalCount = 2;
    } else if (mode === "missing-id") {
      runners = [validRunner(101, "unrelated-a")];
      delete runners[0].id;
      totalCount = 1;
    } else if (mode === "malformed-label") {
      runners = [validRunner(101, "unrelated-a")];
      runners[0].labels[0].name = null;
      totalCount = 1;
    } else {
      runners = [validRunner(101, "unrelated-a"), validRunner(102, "unrelated-b")];
      totalCount = 1;
    }
    const methods = [];
    const adapter = createGithubStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      apiBaseUrl: "https://api.github.test",
      persistRaw: async () => undefined,
      fetchImpl: async (_input, init) => {
        methods.push(init.method);
        return new Response(JSON.stringify({ total_count: totalCount, runners }), {
          headers: { "content-type": "application/json" }
        });
      }
    });
    await assert.rejects(
      adapter.observe(target.github.runner.logicalName, { phase: "before" }),
      mode === "duplicate-id"
        ? /id must be one unique/
        : mode === "duplicate-name"
          ? /name must be unique/
          : mode === "missing-id"
            ? /id must be one unique/
            : mode === "malformed-label"
              ? /labels\[0\]\.name must be bounded/
              : /exceeded its declared total_count/
    );
    assert.deepEqual(methods, ["GET"]);
  }
});

test("an online idle staging runner is refused before unconditional unregister", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  provider.state.runner.status = "online";
  const adapter = createGithubStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.github.test"
  });
  await assert.rejects(
    adapter.observe(target.github.runner.logicalName, { phase: "before" }),
    /runner service must be offline/
  );
  assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
});

test("R2 pagination requires explicit is_truncated and a fresh cursor", async () => {
  for (const mode of ["missing-truncated", "repeated-cursor"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    let objectPage = 0;
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      apiBaseUrl: "https://api.cloudflare.test",
      persistRaw: async () => undefined,
      fetchImpl: async (input, init) => {
        const url = input instanceof URL ? input : new URL(input);
        const body = (result, resultInfo) => new Response(JSON.stringify({
          success: true,
          errors: [],
          result,
          ...(resultInfo === undefined ? {} : { result_info: resultInfo })
        }), { headers: { "content-type": "application/json" } });
        if (!url.pathname.endsWith("/objects")) {
          return provider.fetch(input, init);
        }
        objectPage += 1;
        if (mode === "missing-truncated") {
          return body([], { cursor: "cursor-without-flag" });
        }
        return body(
          [providerObject(target.cloudflare.buckets[0].objects[0])],
          { is_truncated: true, cursor: "same-cursor" }
        );
      }
    });
    await assert.rejects(
      adapter.observe("site-behavior-lab-reports-staging", { phase: "before" }),
      mode === "missing-truncated"
        ? /must declare boolean result_info.is_truncated/
        : /invalid or repeated cursor/
    );
    assert.equal(objectPage, mode === "missing-truncated" ? 1 : 2);
  }
});

test("R2 removal rechecks the exact bucket creation identity before deleting objects", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  const logicalName = "site-behavior-lab-reports-staging";
  const before = await adapter.observe(logicalName, { phase: "before" });
  provider.state.buckets.get(logicalName).creation_date = "2026-08-09T00:00:00.000Z";
  await assert.rejects(
    adapter.remove(logicalName, before.externalIds),
    /listed R2 bucket identity does not match/
  );
  assert.equal(
    provider.calls.some((call) =>
      call.method === "DELETE" && new URL(call.url).pathname.includes("/objects/")
    ),
    false
  );
});

test("R2 capture seals the direct location when the default inventory omits optional metadata", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const sparseList = (fetch) => async (input, init) => {
    const response = await fetch(input, init);
    if (!new URL(input).pathname.endsWith("/r2/buckets")) return response;
    const body = await fixtureResponseJson(response);
    body.result.buckets = body.result.buckets.map(({ name, creation_date }) => ({ name, creation_date }));
    return Response.json(body);
  };
  const { captured } = await captureFixtureTarget(target, {
    captureFetch: sparseList(provider.captureFetch)
  });
  assert.deepEqual(captured.manifest, target);
  const adapter = cloudflareFixtureAdapter(target, { fetch: sparseList(provider.fetch) });
  const bucket = target.cloudflare.buckets[0];
  assert.equal((await adapter.observe(bucket.logicalName, { phase: "before" })).state, "present");
});

function isolatedBucketFixture(location = "wnam", objects = []) {
  const target = stagingTeardownTargetManifestTemplate({
    stagingSourceCommit: COMMIT, accountId: ACCOUNT, zoneId: ZONE
  });
  const bucket = { ...targetManifest().cloudflare.buckets[0], expectedLocation: location, objects };
  target.cloudflare.buckets[0] = bucket;
  const provider = fixtureProvider(target, { compactComputePages: true });
  const list = `/client/v4/accounts/${ACCOUNT}/r2/buckets`;
  const direct = `${list}/${bucket.bucketName}`;
  const rewrite = (fetch, change) => async (input, init) => {
    const response = await fetch(input, init);
    const url = new URL(input);
    if (init.method !== "GET" || !response.ok ||
        ![list, direct, `${direct}/objects`].includes(url.pathname)) return response;
    const body = await fixtureResponseJson(response);
    change(body, url);
    return Response.json(body);
  };
  return { target, bucket, provider, list, direct, rewrite };
}

test("R2 capture and teardown agree on uppercase locations and short object pages without metadata", async () => {
  for (const location of ["wnam", "apac", "eeur", "enam", "weur", "oc"]) {
    const objects = location === "wnam" ? [] : [stagingObject("reports/one.json", 1)];
    const { target, bucket, provider, list, direct, rewrite } = isolatedBucketFixture(location, objects);
    const counts = [];
    const liveShape = (body, url) => {
      if (url.pathname === list) {
        for (const row of body.result.buckets) delete row.location;
      } else if (url.pathname === direct) {
        body.result.location = location.toUpperCase();
      } else {
        counts.push(body.result.length);
        delete body.result_info;
      }
    };
    const { captured } = await captureFixtureTarget(target, {
      captureFetch: rewrite(provider.captureFetch, liveShape)
    });
    assert.deepEqual(captured.manifest, target);
    const adapter = cloudflareFixtureAdapter(captured.manifest, {
      fetch: rewrite(provider.fetch, liveShape)
    });
    const before = await adapter.observe(bucket.logicalName, { phase: "before" });
    assert.equal(before.state, "present");
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
    await adapter.remove(bucket.logicalName, before.externalIds);
    assert.equal((await adapter.observe(bucket.logicalName, { phase: "after" })).state, "absent");
    assert.deepEqual(counts, [objects.length, objects.length, objects.length, 0],
      "capture, initial inventory, immediate recheck and empty readback must all run");
    assert.deepEqual(provider.calls.filter(({ method }) => method !== "GET")
      .map(({ method, url }) => [method, new URL(url).pathname]), [
      ...objects.map(({ key }) => ["DELETE", `${direct}/objects/${key}`]),
      ["DELETE", direct]
    ]);
  }
});

test("R2 capture and the immediate removal check reject ambiguous locations and object page endings", async () => {
  for (const [fault, path, change] of [
    ["unknown location", "", (body) => { body.result.location = "UNKNOWN"; }],
    ["mixed case", "", (body) => { body.result.location = "WnAm"; }],
    ["different location", "", (body) => { body.result.location = "ENAM"; }],
    ["null metadata", "/objects", (body) => { body.result_info = null; }],
    ["empty metadata", "/objects", (body) => { body.result_info = {}; }],
    ["missing truncation flag", "/objects", (body) => { body.result_info = { cursor: "next" }; }],
    ["missing cursor", "/objects", (body) => { body.result_info = { is_truncated: true }; }],
    ["unexpected cursor", "/objects", (body) => { body.cursor = "next"; }],
    ["unknown continuation", "/objects", (body) => { body.next_page_token = "next"; }],
    ["full page", "/objects", (body, url) => {
      body.result = Array.from({ length: Number(url.searchParams.get("per_page")) },
        (_, i) => providerObject(stagingObject(`reports/${i}.json`, i)));
    }]
  ]) {
    const { target, bucket, provider, direct, rewrite } = isolatedBucketFixture();
    let changed = false;
    const inject = (body, url) => {
      if (changed && url.pathname === direct + path) {
        delete body.result_info;
        change(body, url);
      }
    };
    const fetch = rewrite(provider.fetch, inject);
    const adapter = cloudflareFixtureAdapter(target, { fetch });
    const before = await adapter.observe(bucket.logicalName, { phase: "before" });
    changed = true;
    const refusal = /R2 (?:bucket|object)|pagination|cursor|truncat|location/i;
    await assert.rejects(captureFixtureTarget(target, {
      captureFetch: rewrite(provider.captureFetch, inject)
    }), refusal, fault);
    await assert.rejects(cloudflareFixtureAdapter(target, { fetch })
      .observe(bucket.logicalName, { phase: "before" }), refusal, fault);
    await assert.rejects(adapter.remove(bucket.logicalName, before.externalIds), refusal, fault);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("an unlisted R2 target requires an exact 10006 response in capture and both inventories", async () => {
  const target = scannerOnlyTarget();
  const watch = target.cloudflare.buckets[1];
  const path = `/client/v4/accounts/${ACCOUNT}/r2/buckets/${watch.bucketName}`;
  for (const mode of ["absent", "wrong 404", "present"]) {
    const provider = fixtureProvider(target);
    const direct = (fetch) => async (input, init) => {
      const response = await fetch(input, init);
      if (new URL(input).pathname !== path || mode === "absent") return response;
      if (mode === "wrong 404") {
        return Response.json({
          success: false, errors: [{ code: 10007, message: "Not found" }], result: null
        }, { status: 404 });
      }
      return Response.json({
        success: true, errors: [],
        result: { name: watch.bucketName, creation_date: "2026-08-01T00:01:00.000Z" }
      });
    };
    const capture = captureFixtureTarget(target, { captureFetch: direct(provider.captureFetch) });
    const adapter = cloudflareFixtureAdapter(target, { fetch: direct(provider.fetch) });
    const refusal = /10006|absen|unlisted|disagree|returned HTTP 200/i;
    if (mode === "absent") assert.deepEqual((await capture).captured.manifest, target);
    else await assert.rejects(capture, refusal, mode);
    for (const phase of ["before", "after"]) {
      const observed = adapter.observe(watch.logicalName, { phase });
      if (mode === "absent") assert.equal((await observed).state, "absent");
      else await assert.rejects(observed, refusal, mode);
    }
    assert.equal(provider.calls.filter(({ url }) => new URL(url).pathname === path).length, 3, mode);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), mode);
  }
});

test("capture and removal refuse denied or inconsistent default R2 identity before any deletion", async () => {
  for (const [fault, pattern] of [
    ["denied", /returned HTTP 403/],
    ["denied next page", /returned HTTP 403/],
    ["unknown continuation", /unsupported pagination/],
    ["wrong inventory jurisdiction", /jurisdiction/],
    ["wrong direct jurisdiction", /R2 bucket identity|jurisdiction/],
    ["conflicting list location", /R2 bucket identity|location|disagree/],
    ["repeated bucket", /repeated|duplicate/]
  ]) {
    const target = targetManifest();
    const bucket = target.cloudflare.buckets[0];
    const provider = fixtureProvider(target);
    const list = `/client/v4/accounts/${ACCOUNT}/r2/buckets`;
    const path = fault === "wrong direct jurisdiction" ? `${list}/${bucket.bucketName}` : list;
    let injectFault = false;
    const withFault = (fetch) => async (input, init) => {
      const response = await fetch(input, init);
      const url = new URL(input);
      if (!injectFault || url.pathname !== path) return response;
      if (fault === "denied next page" && !url.searchParams.has("cursor")) {
        const body = await fixtureResponseJson(response);
        body.result_info.cursor = "remaining-buckets";
        return Response.json(body);
      }
      if (fault === "denied" || fault === "denied next page") {
        return Response.json({
          success: false,
          errors: [{ code: 10003, message: "Access Denied" }],
          result: null
        }, { status: 403 });
      }
      const body = await fixtureResponseJson(response);
      if (fault === "unknown continuation") {
        body.cursor = "next";
      } else if (fault === "repeated bucket") {
        body.result.buckets.push(body.result.buckets[0]);
      } else if (fault === "conflicting list location") {
        body.result.buckets[0].location = "wnam";
      } else if (path === list) {
        body.result.buckets[0].jurisdiction = "eu";
      } else {
        body.result.jurisdiction = "fedramp";
      }
      return Response.json(body);
    };

    // A valid initial inventory must never mask a failure on the fresh removal check.
    const adapter = cloudflareFixtureAdapter(target, { fetch: withFault(provider.fetch) });
    const before = await adapter.observe(bucket.logicalName, { phase: "before" });
    assert.equal(before.state, "present");
    injectFault = true;
    await assert.rejects(
      captureFixtureTarget(target, { captureFetch: withFault(provider.captureFetch) }),
      pattern,
      fault
    );
    await assert.rejects(
      cloudflareFixtureAdapter(target, { fetch: withFault(provider.fetch) })
        .observe(bucket.logicalName, { phase: "before" }),
      pattern,
      fault
    );
    await assert.rejects(adapter.remove(bucket.logicalName, before.externalIds), pattern, fault);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("R2 bucket configuration inventory refuses every unreviewed delete cascade before mutation", async () => {
  for (const [surface, mutate, pattern] of [
    ["lifecycle", (bucket) => bucket.lifecycleRules[0].enabled = false, /canonical staging cleanup rule/],
    ["CORS", (bucket) => bucket.corsRules.push({ origins: ["https:\/\/example.test"] }), /unreviewed R2 CORS policy/],
    ["lock", (bucket) => bucket.lockRules.push({ id: "lock-rule" }), /unreviewed R2 object-lock rules/],
    ["event", (bucket) => bucket.eventQueues.push({ queueId: "queue-id" }), /unreviewed R2 event notification/],
    ["custom-domain", (bucket) => bucket.customDomains.push({ domain: "bucket.example" }), /attached R2 custom domain/],
    ["managed-domain", (bucket) => bucket.managedDomain.enabled = true, /exact reviewed disabled identity/],
    ["Sippy", (bucket) => bucket.sippy.enabled = true, /R2 Sippy must be disabled/],
    ["catalog", (bucket) => bucket.catalog = true, /R2 Data Catalog configuration/]
  ]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    mutate(provider.state.buckets.get(target.cloudflare.buckets[0].bucketName));
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    await assert.rejects(
      adapter.observe(target.cloudflare.buckets[0].logicalName, { phase: "before" }),
      pattern,
      surface
    );
    assert.equal(
      provider.calls.some((call) => call.method === "DELETE"),
      false,
      `${surface} must fail the complete initial inventory before mutation`
    );
  }
});

test("only the R2 CORS endpoint accepts the exact 10059 absence during inventory and removal", async () => {
  for (const [suffix, code] of [
    ["cors", 10059], ["cors", 10006], ["cors", 10007], ["cors", 99999], ["lock", 10059]
  ]) {
    const { target, bucket, provider, direct } = isolatedBucketFixture();
    let inject = false;
    const fetch = async (input, init) => {
      const response = await provider.fetch(input, init);
      if (!inject || new URL(input).pathname !== `${direct}/${suffix}`) return response;
      return Response.json({
        success: false, result: null, messages: [],
        errors: [{ code, message: "The CORS configuration does not exist." }]
      }, { status: 404 });
    };
    const adapter = cloudflareFixtureAdapter(target, { fetch });
    const before = await adapter.observe(bucket.logicalName, { phase: "before" });
    assert.equal(before.state, "present");
    inject = true;
    const initial = cloudflareFixtureAdapter(target, { fetch })
      .observe(bucket.logicalName, { phase: "before" });
    if (suffix === "cors" && code === 10059) {
      assert.equal((await initial).state, "present");
      await adapter.remove(bucket.logicalName, before.externalIds);
      assert.deepEqual(provider.calls.filter(({ method }) => method !== "GET")
        .map(({ method, url }) => [method, new URL(url).pathname]), [["DELETE", direct]]);
    } else {
      const refusal = /CORS|object-lock|Cloudflare absence|returned HTTP 404/i;
      await assert.rejects(initial, refusal, `${suffix} ${code}`);
      await assert.rejects(adapter.remove(bucket.logicalName, before.externalIds), refusal, `${suffix} ${code}`);
      assert.ok(provider.calls.every(({ method }) => method === "GET"));
    }
  }
});

test("R2 configuration absence accepts only exact codes and normalizes omitted empty lifecycle transitions", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const bucket = provider.state.buckets.get(target.cloudflare.buckets[0].bucketName);
  delete bucket.lifecycleRules[0].storageClassTransitions;
  bucket.eventQueues = null;
  bucket.sippy = null;
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  assert.equal(
    (await adapter.observe(target.cloudflare.buckets[0].logicalName, { phase: "before" })).state,
    "present"
  );

  for (const suffix of ["/sippy", "/event_notifications/r2/"]) {
    const wrong = fixtureProvider(target);
    const wrongAdapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test",
      fetchImpl: async (input, init) => {
        const url = input instanceof URL ? input : new URL(input);
        if (url.pathname.includes(suffix)) {
          return new Response(JSON.stringify({
            success: false,
            errors: [{ code: 99999, message: "different provider error" }],
            messages: [],
            result: null
          }), { status: 404, headers: { "content-type": "application/json" } });
        }
        return wrong.fetch(input, init);
      }
    });
    await assert.rejects(
      wrongAdapter.observe(target.cloudflare.buckets[0].logicalName, { phase: "before" }),
      /exact documented Cloudflare absence envelope/
    );
    assert.equal(wrong.calls.some((call) => call.method === "DELETE"), false);
  }
});

test("R2 object and configuration drift are refused by the immediate pre-delete recheck", async () => {
  for (const mode of ["object-overwrite", "configuration-drift"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const logicalName = target.cloudflare.buckets[0].logicalName;
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    const before = await adapter.observe(logicalName, { phase: "before" });
    const bucket = provider.state.buckets.get(logicalName);
    if (mode === "object-overwrite") {
      const object = bucket.objects.get(target.cloudflare.buckets[0].objects[0].key);
      object.etag = "overwritten-etag";
      object.last_modified = "2026-08-09T00:00:00.000Z";
    } else {
      bucket.corsRules.push({ origins: ["https://example.test"] });
    }
    await assert.rejects(
      adapter.remove(logicalName, before.externalIds),
      mode === "object-overwrite"
        ? /object identities differ/
        : /unreviewed R2 CORS policy/
    );
    assert.equal(
      provider.calls.some((call) =>
        call.method === "DELETE" && new URL(call.url).pathname.includes("/objects/")
      ),
      false
    );
  }
});

test("documented omitted R2 defaults normalize exactly while null and missing identity refuse", async () => {
  {
    const target = targetManifest();
    const bucketTarget = target.cloudflare.buckets[0];
    bucketTarget.expectedLocation = null;
    const provider = fixtureProvider(target);
    const bucket = provider.state.buckets.get(bucketTarget.bucketName);
    bucket.jurisdiction = undefined;
    bucket.location = undefined;
    bucket.storage_class = undefined;
    for (const object of bucket.objects.values()) {
      object.ssec = undefined;
      object.storage_class = undefined;
    }
    const observation = await cloudflareFixtureAdapter(target, provider).observe(
      bucketTarget.logicalName,
      { phase: "before" }
    );
    assert.equal(observation.state, "present");
  }

  for (const mutate of [
    (bucket) => { bucket.location = null; },
    (bucket) => { bucket.objects.values().next().value.ssec = null; },
    (bucket) => { delete bucket.objects.values().next().value.etag; },
    (bucket) => { bucket.location = "enam"; }
  ]) {
    const target = targetManifest();
    const bucketTarget = target.cloudflare.buckets[0];
    bucketTarget.expectedLocation = null;
    const provider = fixtureProvider(target);
    const bucket = provider.state.buckets.get(bucketTarget.bucketName);
    bucket.location = undefined;
    mutate(bucket);
    await assert.rejects(
      cloudflareFixtureAdapter(target, provider).observe(bucketTarget.logicalName, { phase: "before" }),
      /R2 bucket|R2 object|R2 ssec|R2 storage_class|identity|reviewed target/
    );
    assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
  }
});

test("scanner DNS admits only a sealed classic route and its inert proxied record", () => {
  for (const [name, mutate] of [
    ["previous manifest", (dns, target) => { target.schemaVersion = 1; }],
    ["missing field", (dns) => { delete dns.workerRoute; }],
    ["unexpected field", (dns) => { dns.workerRoute.priority = 1; }],
    ["route id", (dns) => { dns.workerRoute.id = "../unreviewed"; }],
    ["pattern", (dns) => { dns.workerRoute.pattern = "*.sitebehavior.org/*"; }],
    ["script", (dns) => { dns.workerRoute.script = "site-behavior-lab-scanner"; }],
    ["watch route", (dns, target) => { target.cloudflare.dns[1].workerRoute = dns.workerRoute; }],
    ["route presence", (dns) => { dns.expectedPresent = false; dns.dnsRecords = []; }],
    ["origin address", (dns) => { dns.dnsRecords[0].content = "2001:db8::1"; }],
    ["type", (dns) => { dns.dnsRecords[0].type = "CNAME"; }],
    ["unproxied", (dns) => { dns.dnsRecords[0].proxied = false; }],
    ["zone", (dns) => { dns.dnsRecords[0].zoneName = "example.org"; }],
    ["ttl", (dns) => { dns.dnsRecords[0].ttl = 60; }],
    ["extra record", (dns) => { dns.dnsRecords.push({ ...dns.dnsRecords[0], id: "second" }); }],
    ["dedicated certificate", (dns) => {
      const pack = certificatePackFixture({
        id: "cert-pack-scanner", hostname: dns.hostname, certificateId: "cert-scanner"
      });
      dns.certificatePackId = pack.id;
      dns.certificateHosts = [dns.hostname];
      dns.certificatePack = projectStagingTeardownCertificatePack(pack, "scanner pack");
      dns.certificatePackSha256 = certificatePackSha256(pack);
    }]
  ]) {
    const target = targetManifest();
    mutate(target.cloudflare.dns[0], target);
    assert.throws(
      () => validateStagingTeardownTargetManifest(target, COMMIT),
      /target manifest has the wrong identity|DNS target|scanner route|scanner DNS/,
      name
    );
  }
});

test("scanner capture binds the active zone and refuses conflicting DNS ownership or ingress", async () => {
  for (const [name, mutate] of [
    ["wrong account", (state) => { state.accountZones[0].account.id = "9".repeat(32); }],
    ["wrong zone", (state) => { state.accountZones[0].name = "example.org"; }],
    ["inactive zone", (state) => { state.accountZones[0].status = "pending"; }],
    ["record zone", (state) => { state.dnsRecords.get("dns-scanner").zone_id = "9".repeat(32); }],
    ["record origin", (state) => { state.dnsRecords.get("dns-scanner").content = "::1"; }],
    ["custom domain", (state, dns) => {
      state.domains.set("unexpected", {
        id: "unexpected", hostname: dns.hostname, service: dns.workerName, cert_id: "unexpected-cert",
        zone_id: ZONE, zone_name: "sitebehavior.org"
      });
    }],
    ["dedicated certificate", (state, dns) => {
      state.certificates.set("unexpected", certificatePackFixture({
        id: "unexpected", hostname: dns.hostname, certificateId: "unexpected-cert"
      }));
    }],
    ["hostname-specific child of a wildcard pack", (state, dns) => {
      state.certificates.set("unexpected", certificatePackFixture({
        id: "unexpected", hostname: "*.sitebehavior.org",
        certificates: [{ id: "explicit-child", hosts: [dns.hostname], status: "active" }]
      }));
    }],
    ["duplicate route", (state) => { state.classicWorkerRoutes.push({ ...state.classicWorkerRoutes[0] }); }],
    ["extra attachment", (state) => {
      state.classicWorkerRoutes.push({
        ...state.classicWorkerRoutes[0], id: "5".repeat(32), pattern: "elsewhere.sitebehavior.org/*"
      });
    }],
    ["wrong Worker", (state) => { state.classicWorkerRoutes[0].script = "unrelated-worker"; }]
  ]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    mutate(provider.state, target.cloudflare.dns[0]);
    await assert.rejects(captureFixtureTarget(target, provider), /zone|account|DNS|route|certificate|domain/i, name);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), name);
  }
});

test("overlapping routes and exclusions block scanner capture and hosted mutation", async () => {
  for (const pattern of [
    "*.sitebehavior.org/*", "*sitebehavior.org/*", "https://scan-staging.sitebehavior.org/private/*",
    "http://SCAN-STAGING.sitebehavior.org/*", "scan-staging.sitebehavior.org/health"
  ]) {
    const target = targetManifest();
    const dns = target.cloudflare.dns[0];
    const provider = fixtureProvider(target);
    const adapter = cloudflareFixtureAdapter(target, provider);
    const before = await adapter.observe(dns.logicalName, { phase: "before" });
    provider.state.classicWorkerRoutes.push({
      id: "4".repeat(32), zoneId: ZONE, pattern, script: pattern.includes("private") ? null : "other"
    });
    await assert.rejects(captureFixtureTarget(target, provider), /route/i, pattern);
    await assert.rejects(adapter.remove(dns.logicalName, before.externalIds), /route/i, pattern);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), pattern);
  }
});

test("a paginated response cannot prove that a staging route is absent", async () => {
  const target = targetManifest();
  const dns = target.cloudflare.dns[0];
  dns.workerRoute = null;
  const provider = fixtureProvider(target);
  const truncated = (fetch) => async (input, init) => {
    const response = await fetch(input, init);
    if (!new URL(input).pathname.endsWith("/workers/routes")) return response;
    return Response.json({
      ...await fixtureResponseJson(response),
      result_info: { page: 1, total_pages: 2 }
    });
  };
  await assert.rejects(
    captureFixtureTarget(target, { captureFetch: truncated(provider.captureFetch) }),
    /single-page classic Worker route inventory/
  );
  const adapter = cloudflareFixtureAdapter(target, { fetch: truncated(provider.fetch) });
  await assert.rejects(adapter.observe(dns.logicalName, { phase: "before" }), /single-page classic Worker route inventory/);
  assert.ok(provider.calls.every(({ method }) => method === "GET"));
});

test("scanner route and DNS recovery removes only the sealed components in order and leaves TLS alone", async () => {
  for (const remaining of ["both", "route", "record", "neither"]) {
    const target = targetManifest();
    const dns = target.cloudflare.dns[0];
    if (remaining === "record" || remaining === "neither") dns.workerRoute = null;
    if (remaining === "route" || remaining === "neither") dns.dnsRecords = [];
    dns.expectedPresent = remaining !== "neither";
    const provider = fixtureProvider(target);
    const otherRoute = {
      id: "4".repeat(32), zoneId: ZONE, pattern: "scan.sitebehavior.org/*", script: "production"
    };
    provider.state.classicWorkerRoutes.push(otherRoute);
    const hosts = ["*.sitebehavior.org", "sitebehavior.org"];
    provider.state.certificates.set("universal", {
      id: "universal", type: "universal", hosts, status: "active",
      certificates: [{ id: "shared", hosts, status: "active" }]
    });
    // Current DNS responses can omit zone metadata. Only the verified zone
    // endpoint may supply it to the projection for both capture and cleanup.
    const record = provider.state.dnsRecords.get("dns-scanner");
    if (record) {
      delete record.zone_id;
      delete record.zone_name;
    }
    const { captured } = await captureFixtureTarget(target, provider);
    assert.deepEqual(captured.manifest, target);
    const adapter = cloudflareFixtureAdapter(target, provider);
    const before = await adapter.observe(dns.logicalName, { phase: "before" });
    const ids = [
      ...dns.dnsRecords.map(({ id }) => `dns-record:${id}`),
      ...(dns.workerRoute ? [`worker-route:${dns.workerRoute.id}`] : [])
    ];
    assert.deepEqual(before.externalIds, ids);
    if (dns.expectedPresent) await adapter.remove(dns.logicalName, before.externalIds);
    const after = await adapter.observe(dns.logicalName, { phase: "after" });
    assert.equal(after.state, "absent");
    assert.deepEqual(after.externalIds, []);
    const zone = `/client/v4/zones/${ZONE}`;
    const deleted = provider.calls.filter(({ method }) => method === "DELETE")
      .map(({ url }) => new URL(url).pathname);
    assert.deepEqual(deleted, [
      ...(dns.workerRoute ? [`${zone}/workers/routes/${dns.workerRoute.id}`] : []),
      ...dns.dnsRecords.map(({ id }) => `${zone}/dns_records/${id}`)
    ]);
    assert.deepEqual(provider.state.classicWorkerRoutes, [otherRoute]);
    assert.equal(provider.state.certificates.get("universal").status, "active");
  }
});

test("scanner route inventory and the immediate GET accept an omitted or explicitly false fail-open flag", async () => {
  for (const fields of [{}, { request_limit_fail_open: false }]) {
    const target = scannerOnlyTarget();
    const dns = target.cloudflare.dns[0];
    const provider = fixtureProvider(target, { compactComputePages: true });
    Object.assign(provider.state.classicWorkerRoutes[0], fields);
    const { captured } = await captureFixtureTarget(target, provider);
    assert.deepEqual(captured.manifest, target);
    const adapter = cloudflareFixtureAdapter(captured.manifest, provider);
    const before = await adapter.observe(dns.logicalName, { phase: "before" });
    await adapter.remove(dns.logicalName, before.externalIds);
    const zone = `/client/v4/zones/${ZONE}`;
    const routePath = `${zone}/workers/routes/${dns.workerRoute.id}`;
    assert.deepEqual(provider.calls.filter(({ url }) => new URL(url).pathname === routePath)
      .map(({ method }) => method), ["GET", "DELETE"]);
    assert.deepEqual(provider.calls.filter(({ method }) => method !== "GET")
      .map(({ url }) => new URL(url).pathname), [routePath, `${zone}/dns_records/${dns.dnsRecords[0].id}`]);
    assert.equal((await adapter.observe(dns.logicalName, { phase: "after" })).state, "absent");
  }
});

test("scanner route capture, recheck and immediate GET refuse unsafe or unknown route fields before deletion", async () => {
  for (const fields of [
    { request_limit_fail_open: true },
    { request_limit_fail_open: null },
    { request_limit_fail_open: "false" },
    { request_limit_fail_open: 0 },
    { request_limit_fail_open: false, priority: 1 }
  ]) {
    const target = scannerOnlyTarget();
    const dns = target.cloudflare.dns[0];
    const provider = fixtureProvider(target, { compactComputePages: true });
    const adapter = cloudflareFixtureAdapter(target, provider);
    const before = await adapter.observe(dns.logicalName, { phase: "before" });
    Object.assign(provider.state.classicWorkerRoutes[0], fields);
    await assert.rejects(captureFixtureTarget(target, provider), /route/i);
    await assert.rejects(adapter.remove(dns.logicalName, before.externalIds), /route/i);

    // A clean list cannot vouch for the writer's separate route-by-ID read.
    provider.state.classicWorkerRoutes[0] = { ...dns.workerRoute, zoneId: ZONE };
    const path = `/client/v4/zones/${ZONE}/workers/routes/${dns.workerRoute.id}`;
    let detailReads = 0;
    const detailAdapter = cloudflareFixtureAdapter(target, {
      fetch: async (input, init) => {
        const response = await provider.fetch(input, init);
        if (init.method !== "GET" || new URL(input).pathname !== path) return response;
        detailReads++;
        const body = await fixtureResponseJson(response);
        Object.assign(body.result, fields);
        return Response.json(body);
      }
    });
    const valid = await detailAdapter.observe(dns.logicalName, { phase: "before" });
    await assert.rejects(detailAdapter.remove(dns.logicalName, valid.externalIds), /route/i);
    assert.equal(detailReads, 1);
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("scanner cleanup refuses route and DNS drift before deleting either component", async () => {
  const missing = "reviewed scanner route id does not match the reviewed target identity";
  const changed = "DNS records do not match the exact reviewed stable provider state";
  for (const [name, reason, mutate] of [
    ["missing route", missing, (state) => { state.classicWorkerRoutes = []; }],
    ["route identity", missing, (state) => { state.classicWorkerRoutes[0].id = "4".repeat(32); }],
    ["route pattern", "scanner has an unexpected attached classic route or overlapping route", (state) => { state.classicWorkerRoutes[0].pattern = "other.sitebehavior.org/*"; }],
    ["route script", "scanner route must match the exact staging pattern, Worker and route id", (state) => { state.classicWorkerRoutes[0].script = "another-worker"; }],
    ["missing DNS record", changed, (state) => { state.dnsRecords.delete("dns-scanner"); }],
    ["DNS data", changed, (state) => { state.dnsRecords.get("dns-scanner").comment = "changed"; }]
  ]) {
    const target = targetManifest();
    const dns = target.cloudflare.dns[0];
    const provider = fixtureProvider(target);
    const adapter = cloudflareFixtureAdapter(target, provider);
    const before = await adapter.observe(dns.logicalName, { phase: "before" });
    mutate(provider.state);
    const message = reason === changed ? `${dns.logicalName} ${reason}` : reason;
    await assert.rejects(adapter.remove(dns.logicalName, before.externalIds), { message }, name);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), name);
  }
});

test("route deletion checks the immediate detail, response identity and fresh absence before DNS", async () => {
  const attached = "scanner still has an attached classic route or its reviewed id was reused";
  for (const [fault, reason] of [
    ["changed-detail", "scanner route must match the exact staging pattern, Worker and route id"],
    ["wrong-return-id", "scanner route deletion result id does not match the reviewed target identity"],
    ["reappeared", attached], ["reused-id", attached],
    ["dns-changed", "acquired an unreviewed or changed DNS record before deletion"]
  ]) {
    const target = targetManifest();
    const dns = target.cloudflare.dns[0];
    const provider = fixtureProvider(target);
    const routePath = `/client/v4/zones/${ZONE}/workers/routes/${dns.workerRoute.id}`;
    let exercised = false;
    const adapter = cloudflareFixtureAdapter(target, {
      fetch: async (input, init) => {
        const response = await provider.fetch(input, init);
        // Reuse the original ID for a different host after the first successful
        // route absence check but before the final DNS identity check.
        if (fault === "reused-id" && new URL(input).pathname.endsWith("/dns_records") &&
            provider.state.classicWorkerRoutes.length === 0) {
          exercised = true;
          provider.state.classicWorkerRoutes.push({
            id: dns.workerRoute.id, zoneId: ZONE, pattern: "scan.sitebehavior.org/*", script: "production"
          });
        }
        if (new URL(input).pathname !== routePath) return response;
        if (init.method === "GET" && fault === "changed-detail") {
          exercised = true;
          return Response.json({ success: true, errors: [], result: { ...dns.workerRoute, script: "other" } });
        }
        if (init.method === "DELETE") {
          if (fault !== "reused-id") exercised = true;
          if (fault === "wrong-return-id") {
            return Response.json({ success: true, errors: [], result: { id: "4".repeat(32) } });
          }
          if (fault === "reappeared") {
            provider.state.classicWorkerRoutes.push({ ...dns.workerRoute, zoneId: ZONE });
          }
          if (fault === "dns-changed") provider.state.dnsRecords.get("dns-scanner").tags.push("changed");
        }
        return response;
      }
    });
    const before = await adapter.observe(dns.logicalName, { phase: "before" });
    const message = fault === "dns-changed" ? `${dns.logicalName} ${reason}` : reason;
    await assert.rejects(adapter.remove(dns.logicalName, before.externalIds), { message }, fault);
    assert.ok(exercised, fault);
    assert.deepEqual(
      provider.calls.filter(({ method }) => method === "DELETE").map(({ url }) => new URL(url).pathname),
      fault === "changed-detail" ? [] : [routePath]
    );
  }
});

test("a reviewed scanner route cannot return before Worker deletion or appear in another zone", async () => {
  for (const zoneId of [ZONE, "d".repeat(32)]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const adapter = cloudflareFixtureAdapter(target, provider);
    const worker = target.cloudflare.workers[0];
    const before = await adapter.observe(worker.logicalName, { phase: "before" });
    provider.state.classicWorkerRoutes[0].zoneId = zoneId;
    await assert.rejects(adapter.remove(worker.logicalName, before.externalIds), /route/i);
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("custom-domain deletion accepts the exact pinned DNS record cascading absent", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target, { cascadeDns: true });
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  const logicalName = "scan-watch-staging.sitebehavior.org";
  const before = await adapter.observe(logicalName, { phase: "before" });
  assert.equal(before.state, "present");
  await adapter.remove(logicalName, before.externalIds);
  const after = await adapter.observe(logicalName, { phase: "after" });
  assert.equal(after.state, "absent");
  assert.equal(
    provider.calls.some((call) =>
      call.method === "DELETE" && new URL(call.url).pathname.includes("/dns_records/")
    ),
    false,
    "a provider-cascaded exact record must not receive a blind second DELETE"
  );
});

test("Cloudflare mutation envelopes and returned identities are authoritative", async () => {
  const target = targetManifest();
  const logicalName = target.cloudflare.dns[1].logicalName;
  for (const mode of ["failure-envelope", "wrong-record-id"]) {
    const provider = fixtureProvider(target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test",
      fetchImpl: async (input, init) => {
        const url = input instanceof URL ? input : new URL(input);
        if (mode === "failure-envelope" && init.method === "DELETE" && url.pathname.includes("/workers/domains/")) {
          return new Response(JSON.stringify({
            success: false,
            errors: [{ code: 1000, message: "private provider detail" }]
          }), { headers: { "content-type": "application/json" } });
        }
        if (mode === "wrong-record-id" && init.method === "DELETE" && url.pathname.includes("/dns_records/")) {
          return new Response(JSON.stringify({
            success: true,
            errors: [],
            result: { id: "different-reviewed-id" }
          }), { headers: { "content-type": "application/json" } });
        }
        return provider.fetch(input, init);
      }
    });
    const before = await adapter.observe(logicalName, { phase: "before" });
    await assert.rejects(
      adapter.remove(logicalName, before.externalIds),
      mode === "failure-envelope" ? /did not report success/ : /result id does not match/
    );
  }
});

test("certificate deletion binds the Worker-domain cert to one advanced pack and converges", async () => {
  const target = targetManifest();
  const dnsTarget = target.cloudflare.dns[1];
  dnsTarget.certificatePackId = "cert-pack-watch";
  dnsTarget.certificateHosts = [dnsTarget.hostname];
  const provider = fixtureProvider(target, { certificatePollsBeforeDeleted: 1 });
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    sleepImpl: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  const before = await adapter.observe(dnsTarget.logicalName, { phase: "before" });
  await adapter.remove(dnsTarget.logicalName, before.externalIds);
  const after = await adapter.observe(dnsTarget.logicalName, { phase: "after" });
  assert.equal(after.state, "absent");
  assert.equal(provider.state.certificates.get(dnsTarget.certificatePackId).status, "deleted");

  const mismatchedProvider = fixtureProvider(target);
  mismatchedProvider.state.domains.get(dnsTarget.workerDomainId).cert_id = "other-cert";
  const mismatched = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: mismatchedProvider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  await assert.rejects(
    mismatched.observe(dnsTarget.logicalName, { phase: "before" }),
    /Worker domain certificate id does not match/
  );
});

test("the complete certificate pack and every child status are sealed before mutation", async () => {
  for (const drift of ["extra-child", "child-status"]) {
    const target = targetManifest();
    const dnsTarget = target.cloudflare.dns[1];
    const provider = fixtureProvider(target);
    const pack = provider.state.certificates.get(dnsTarget.certificatePackId);
    if (drift === "extra-child") {
      pack.certificates.push({
        id: "unreviewed-certificate-child",
        hosts: [dnsTarget.hostname],
        status: "active"
      });
    } else {
      pack.certificates[0].status = "pending_validation";
    }
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(
      adapter.observe(dnsTarget.logicalName, { phase: "before" }),
      /complete certificate pack changed after review/
    );
    assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
  }
});

test("omitted optional DNS modification timestamps normalize to explicit target sentinels", async () => {
  const target = targetManifest();
  const dnsTarget = target.cloudflare.dns[0];
  const expectedRecord = dnsTarget.dnsRecords[0];
  expectedRecord.commentModifiedOn = null;
  expectedRecord.tagsModifiedOn = null;
  const provider = fixtureProvider(target);
  const providerRecord = provider.state.dnsRecords.get(expectedRecord.id);
  delete providerRecord.comment_modified_on;
  delete providerRecord.tags_modified_on;
  const observation = await cloudflareFixtureAdapter(target, provider).observe(
    dnsTarget.logicalName,
    { phase: "before" }
  );
  assert.equal(observation.state, "present");
});

test("DNS provider metadata and modification timestamps are part of the exact deletion identity", async () => {
  for (const mutate of [
    (record) => { record.meta = { ...record.meta, auto_added: true }; },
    (record) => { record.tags_modified_on = "2026-08-02T00:00:00.000Z"; }
  ]) {
    const target = targetManifest();
    const dnsTarget = target.cloudflare.dns[0];
    const provider = fixtureProvider(target);
    mutate(provider.state.dnsRecords.get(dnsTarget.dnsRecords[0].id));
    await assert.rejects(
      cloudflareFixtureAdapter(target, provider).observe(dnsTarget.logicalName, { phase: "before" }),
      /DNS records do not match the exact reviewed stable provider state/
    );
    assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
  }
});

test("compound DNS teardown resumes from exact domain, record, and certificate cut points", async () => {
  for (const survivor of ["records-and-certificate", "certificate-only", "records-only"]) {
    const target = targetManifest();
    const dnsTarget = target.cloudflare.dns[1];
    dnsTarget.workerDomainExpectedPresent = false;
    dnsTarget.workerDomainId = null;
    dnsTarget.workerDomainCertId = null;
    if (survivor !== "records-only") {
      dnsTarget.certificatePackId = "cert-pack-watch";
      dnsTarget.certificateHosts = [dnsTarget.hostname];
      dnsTarget.certificatePack = projectStagingTeardownCertificatePack(certificatePackFixture({
        id: dnsTarget.certificatePackId,
        hostname: dnsTarget.hostname,
        certificateId: null
      }), `${survivor} recovery certificate pack`);
      dnsTarget.certificatePackSha256 = stagingTeardownProjectionSha256(
        dnsTarget.certificatePack
      );
    } else {
      dnsTarget.certificatePackId = null;
      dnsTarget.certificateHosts = [];
      dnsTarget.certificatePack = null;
      dnsTarget.certificatePackSha256 = null;
    }
    if (survivor === "certificate-only") dnsTarget.dnsRecords = [];
    dnsTarget.expectedPresent =
      dnsTarget.dnsRecords.length > 0 || dnsTarget.certificatePackId !== null;
    validateStagingTeardownTargetManifest(target, COMMIT);

    const provider = fixtureProvider(target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      sleepImpl: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    const before = await adapter.observe(dnsTarget.logicalName, { phase: "before" });
    assert.equal(before.state, "present");
    await adapter.remove(dnsTarget.logicalName, before.externalIds);
    const after = await adapter.observe(dnsTarget.logicalName, { phase: "after" });
    assert.equal(after.state, "absent");
    assert.equal(
      provider.calls.some((call) =>
        call.method === "DELETE" && new URL(call.url).pathname.includes("/workers/domains/")
      ),
      false,
      `${survivor} recovery must not synthesize a missing parent-domain DELETE`
    );
  }
});

test("DNS target drift is refused by the immediate pre-mutation component rebind", async () => {
  for (const drift of ["service", "zone", "record-metadata"]) {
    const target = targetManifest();
    const dnsTarget = target.cloudflare.dns[1];
    const provider = fixtureProvider(target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    const before = await adapter.observe(dnsTarget.logicalName, { phase: "before" });
    if (drift === "service") {
      provider.state.domains.get(dnsTarget.workerDomainId).service = "unreviewed-production-worker";
    } else if (drift === "zone") {
      provider.state.domains.get(dnsTarget.workerDomainId).zone_id = "0".repeat(32);
    } else {
      provider.state.dnsRecords.get(dnsTarget.dnsRecords[0].id).tags.push("changed-after-review");
    }
    await assert.rejects(
      adapter.remove(dnsTarget.logicalName, before.externalIds),
      drift === "service"
        ? /Worker domain service does not match/
        : drift === "zone"
          ? /Worker domain zone id does not match/
          : /unreviewed or changed DNS record/
    );
    assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
  }
});

test("each DNS record is rebound by id immediately before its own DELETE", async () => {
  const target = targetManifest();
  const dnsTarget = target.cloudflare.dns[1];
  const second = stagingDnsRecord({
    id: "dns-watch-second",
    name: dnsTarget.hostname,
    content: "site-behavior-lab-watch-staging.workers.dev",
    minute: "02"
  });
  dnsTarget.dnsRecords.push(second);
  dnsTarget.dnsRecords.sort((left, right) =>
    compareStagingTeardownCodeUnits(left.id, right.id)
  );
  const provider = fixtureProvider(target);
  const firstId = dnsTarget.dnsRecords[0].id;
  const secondId = dnsTarget.dnsRecords[1].id;
  const fetchImpl = async (url, init) => {
    const response = await provider.fetch(url, init);
    if (
      init.method === "DELETE" &&
      new URL(url).pathname.endsWith(`/dns_records/${firstId}`)
    ) {
      provider.state.dnsRecords.get(secondId).comment = "changed between record deletes";
    }
    return response;
  };
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  const before = await adapter.observe(dnsTarget.logicalName, { phase: "before" });
  await assert.rejects(
    adapter.remove(dnsTarget.logicalName, before.externalIds),
    /DNS record changed or disappeared immediately before deletion/
  );
  assert.equal(provider.state.dnsRecords.has(firstId), false);
  assert.equal(provider.state.dnsRecords.has(secondId), true);
  assert.equal(
    provider.calls.some((call) =>
      call.method === "DELETE" &&
      new URL(call.url).pathname.endsWith(`/dns_records/${secondId}`)
    ),
    false
  );
});

test("container application inventory refuses malformed identities and pagination before mutation", async () => {
  for (const mode of [
    "missing-name", "duplicate-id", "missing-result-info", "empty-token", "full-final-page"
  ]) {
    const target = targetManifest();
    const container = target.cloudflare.containers[0];
    const provider = fixtureProvider(target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: async (input, init) => {
        const response = await provider.fetch(input, init);
        const url = input instanceof URL ? input : new URL(input);
        if (!url.pathname.endsWith("/containers/dash/applications") ||
          url.searchParams.has("page_token")) return response;
        const body = await fixtureResponseJson(response);
        if (mode === "missing-name") delete body.result[0].name;
        if (mode === "duplicate-id") body.result[1].id = body.result[0].id;
        if (mode === "missing-result-info") delete body.result_info;
        if (mode === "empty-token") body.result_info.next_page_token = "";
        if (mode === "full-final-page") body.result_info.next_page_token = null;
        return new Response(JSON.stringify(body), {
          status: response.status,
          headers: { "content-type": "application/json" }
        });
      },
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    await assert.rejects(
      adapter.observe(container.logicalName, { phase: "before" }),
      mode === "missing-name"
        ? /invalid identity/
        : mode === "duplicate-id"
          ? /repeated an id/
          : mode === "missing-result-info"
            ? /unsupported result_info/
            : mode === "empty-token"
              ? /invalid page token/
              : /full container application page omitted a continuation token/
    );
    assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
  }
});

test("container jobs omission and false are equivalent while job mode is refused before mutation", async () => {
  {
    const target = targetManifest();
    const container = target.cloudflare.containers[0];
    const provider = fixtureProvider(target);
    provider.state.containers.get(container.applicationId).jobs = false;
    assert.equal(
      (await cloudflareFixtureAdapter(target, provider)
        .observe(container.logicalName, { phase: "before" })).state,
      "present"
    );
    assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
  }
  for (const jobs of [true, null, "false"]) {
    const target = targetManifest();
    const container = target.cloudflare.containers[0];
    const provider = fixtureProvider(target);
    provider.state.containers.get(container.applicationId).jobs = jobs;
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(
      adapter.observe(container.logicalName, { phase: "before" }),
      /jobs must be absent or false; job-mode applications cannot be proven drained/
    );
    assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
  }
});

function drainedApplicationHealth() {
  return {
    errors: [],
    instances: { active: 0, assigned: 0, healthy: 0, stopped: 0, failed: 0, scheduling: 0, starting: 0 }
  };
}

test("capture seals both drained application health formats and preserves nanosecond update times", async () => {
  const legacy = { instances: { active: 0, healthy: 0, failed: 0, starting: 0, scheduling: 0 } };
  for (const fields of [
    { health: legacy },
    { health: drainedApplicationHealth() },
    { updated_at: "2026-08-01T00:00:00.000Z" },
    { health: drainedApplicationHealth(), updated_at: "2026-08-01T00:01:00.123456789Z" }
  ]) {
    const target = scannerOnlyTarget();
    const container = target.cloudflare.containers[0];
    const provider = fixtureProvider(target, { compactComputePages: true });
    const app = provider.state.containers.get(container.applicationId);
    Object.assign(app, fields);
    const { captured } = await captureFixtureTarget(target, provider);
    assert.equal(captured.manifest.cloudflare.containers[0].applicationSha256,
      sha256Bytes(serializeCanonicalEvidence({ ...app, jobs: false })));
    const adapter = cloudflareFixtureAdapter(captured.manifest, provider);
    const before = await adapter.observe(container.logicalName, { phase: "before" });
    assert.equal(before.state, "present");
    app.updated_at = "2026-08-01T00:01:00.123456790Z";
    await assert.rejects(adapter.remove(container.logicalName, before.externalIds),
      /complete container application projection changed after review/);
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("container capture and hosted inventory reject invalid timestamps, health errors and undrained counts", async () => {
  for (const [fault, mutate] of [
    ["invalid update", (app) => { app.updated_at = "not-a-timestamp"; }],
    ["null update", (app) => { app.updated_at = null; }],
    ["before creation", (app) => { app.updated_at = "2026-07-31T23:59:59.999999999Z"; }],
    ["earlier within a millisecond", (app) => {
      app.created_at = "2026-08-01T00:00:00.123456789Z";
      app.updated_at = "2026-08-01T00:00:00.123456788Z";
    }],
    ["reported errors", (app) => { app.health.errors.push({ code: "scheduling" }); }],
    ["null errors", (app) => { app.health.errors = null; }],
    ["missing errors", (app) => { delete app.health.errors; }],
    ["unknown field", (app) => { app.health.status = "ok"; }],
    ["unknown count", (app) => { app.health.instances.pending = 0; }],
    ["partial counts", (app) => { delete app.health.instances.assigned; }],
    ["legacy counts with errors", (app) => {
      delete app.health.instances.assigned;
      delete app.health.instances.stopped;
    }],
    ["non-numeric count", (app) => { app.health.instances.assigned = "0"; }],
    ...Object.keys(drainedApplicationHealth().instances).map((field) =>
      [field, (app) => { app.health.instances[field] = 1; }])
  ]) {
    const target = scannerOnlyTarget();
    const container = target.cloudflare.containers[0];
    const provider = fixtureProvider(target, { compactComputePages: true });
    const app = provider.state.containers.get(container.applicationId);
    app.health = drainedApplicationHealth();
    mutate(app);
    await assert.rejects(captureFixtureTarget(target, provider), /health|updated_at/, fault);
    await assert.rejects(cloudflareFixtureAdapter(target, provider)
      .observe(container.logicalName, { phase: "before" }), /health|updated_at/, fault);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("container application, deployment, rollout, and placement state is re-sealed immediately before deletion", async () => {
  for (const surface of ["application", "deployment", "rollout", "instance"]) {
    const target = targetManifest();
    const container = target.cloudflare.containers[0];
    const provider = fixtureProvider(target);
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl: provider.fetch,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    const before = await adapter.observe(container.logicalName, { phase: "before" });
    if (surface === "application") {
      provider.state.containers.get(container.applicationId).configuration.image =
        `registry.cloudflare.com/${ACCOUNT}/changed@sha256:${"9".repeat(64)}`;
    } else if (surface === "deployment") {
      provider.state.containerDeployments.get(container.applicationId)[0]
        .location.region = "unreviewed";
    } else if (surface === "rollout") {
      provider.state.containerRollouts.get(container.applicationId)[0].status = "pending";
    } else {
      provider.state.containerInstances.get(container.applicationId).instances.push({
        id: "still-running-placement"
      });
    }
    await assert.rejects(
      adapter.remove(container.logicalName, before.externalIds),
      surface === "application"
        ? /reviewed resolved image digest/
        : surface === "deployment"
          ? /complete container deployment set changed after review/
          : surface === "rollout"
          ? /must be one terminal container rollout status/
            : /durable jobs are not quiescent/
    );
    assert.equal(
      provider.calls.some((call) => call.method === "DELETE"),
      false,
      `${surface} drift must be refused before any container mutation`
    );
  }
});

test("progressing container rollouts refuse the initial inventory without mutation", async () => {
  const target = targetManifest();
  const container = target.cloudflare.containers[0];
  const provider = fixtureProvider(target);
  provider.state.containerRollouts.get(container.applicationId)[0].status = "progressing";
  const adapter = cloudflareFixtureAdapter(target, provider);
  await assert.rejects(
    adapter.observe(container.logicalName, { phase: "before" }),
    /must be one terminal container rollout status/
  );
  assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
});

test("container rollout pagination uses the provider-final cursor before canonical sorting", async () => {
  const target = targetManifest();
  const container = target.cloudflare.containers[0];
  const ids = [
    "container-rollout-999",
    ...Array.from({ length: 99 }, (_, index) =>
      `container-rollout-${String(index).padStart(3, "0")}`
    ),
    "container-rollout-100"
  ];
  const rollouts = ids.map((id, index) => containerRolloutFixture({
    id,
    applicationId: container.applicationId,
    index
  }));
  target.cloudflare.containers[0].rolloutsSha256 = sha256Bytes(
    serializeCanonicalEvidence([...rollouts].sort((left, right) =>
      compareStagingTeardownCodeUnits(left.id, right.id)
    ))
  );
  const provider = fixtureProvider(target);
  provider.state.containerRollouts.set(container.applicationId, rollouts);
  const adapter = cloudflareFixtureAdapter(target, provider);
  const observation = await adapter.observe(container.logicalName, { phase: "before" });
  assert.equal(observation.state, "present");
  const rolloutCalls = provider.calls.filter((call) =>
    new URL(call.url).pathname.endsWith(`/${container.applicationId}/rollouts`)
  );
  assert.equal(rolloutCalls.length, 2);
  assert.equal(
    new URL(rolloutCalls[1].url).searchParams.get("last"),
    rollouts[99].id,
    "the second page must start after the provider page's final row"
  );
});

test("live container placements refuse initial inventory and the immediate pre-Worker check", async () => {
  for (const phase of ["initial", "pre-worker-delete"]) {
    const target = targetManifest();
    const container = target.cloudflare.containers[0];
    const worker = target.cloudflare.workers[0];
    const provider = fixtureProvider(target);
    const adapter = cloudflareFixtureAdapter(target, provider);
    if (phase === "pre-worker-delete") {
      const before = await adapter.observe(worker.logicalName, { phase: "before" });
      provider.state.classicWorkerRoutes = [];
      provider.state.containerInstances.get(container.applicationId).instances.push({
        id: "late-running-placement"
      });
      await assert.rejects(
        adapter.remove(worker.logicalName, before.externalIds),
        /durable jobs are not quiescent/
      );
    } else {
      provider.state.containerInstances.get(container.applicationId).instances.push({
        id: "already-running-placement"
      });
      await assert.rejects(
        adapter.observe(container.logicalName, { phase: "before" }),
        /durable jobs are not quiescent/
      );
    }
    assert.equal(
      provider.calls.some((call) => call.method === "DELETE"),
      false,
      `${phase} live placement must refuse before mutation`
    );
  }
});

function idleScannerFixture(index = 0) {
  const target = index === 0 ? scannerOnlyTarget() : targetManifest();
  const provider = fixtureProvider(target, { compactComputePages: true });
  const container = target.cloudflare.containers[index];
  const id = container.applicationId;
  const app = provider.state.containers.get(id);
  delete app.affinities;
  app.network = { mode: "private" };
  app.observability = { logs: { enabled: false } };
  app.instances = 1;
  app.updated_at = "2026-08-01T00:02:00.123456789Z";
  app.health = drainedApplicationHealth();
  app.health.instances.healthy = 1;
  const deployments = provider.state.containerDeployments.get(id);
  const deployment = deployments[0];
  const placement = {
    id: "retained-placement", created_at: "2026-08-01T00:03:00.000Z",
    deployment_id: deployment.id, deployment_version: deployment.version,
    terminate: false, events: [], last_update: "2026-08-01T00:04:00.123456789Z",
    status: { health: "running", container_status: "stopped", host: "host-1" }
  };
  Object.assign(deployment, {
    type: "durable_object", deployment_type: "default", current_placement: placement,
    command: [], entrypoint: [], runtime: "firecracker", disk: { size_mb: 1024 },
    observability: { logs: { enabled: false } }
  });
  const rollouts = provider.state.containerRollouts.get(id);
  const instances = provider.state.containerInstances.get(id);
  rollouts.length = 0;
  instances.durableObjects.length = 0;
  // Recompute the fixture hashes independently so a malformed state cannot
  // pass a negative test merely by failing a digest comparison.
  const seal = () => {
    container.applicationSha256 = stagingTeardownProjectionSha256({ jobs: false, ...app });
    container.deploymentsSha256 = stagingTeardownProjectionSha256(deployments);
    container.rolloutsSha256 = stagingTeardownProjectionSha256(rollouts);
    container.inactiveDurableObjectsSha256 = stagingTeardownProjectionSha256(
      normalizedInactiveContainerDurableObjects(instances.durableObjects)
    );
  };
  seal();
  return { target, provider, container, app, deployment, deployments, placement, rollouts, instances, seal };
}

async function verifyIdleScannerCleanup({ target, provider, container, app }) {
  const { captured } = await captureFixtureTarget(target, provider);
  assert.deepEqual(captured.manifest, target);
  assert.ok(provider.calls.every(({ method }) => method === "GET"));
  app.jobs = false;
  const worker = target.cloudflare.workers[0];
  const adapter = cloudflareFixtureAdapter(captured.manifest, provider);
  const workerBefore = await adapter.observe(worker.logicalName, { phase: "before" });
  const appBefore = await adapter.observe(container.logicalName, { phase: "before" });
  assert.equal(appBefore.state, "present");
  provider.state.classicWorkerRoutes = [];
  await adapter.remove(worker.logicalName, workerBefore.externalIds);
  await adapter.remove(container.logicalName, appBefore.externalIds);
  assert.equal((await adapter.observe(container.logicalName, { phase: "after" })).state, "absent");
  const account = `/client/v4/accounts/${ACCOUNT}`;
  const appPath = `${account}/containers/applications/${container.applicationId}`;
  const writes = provider.calls.filter(({ method }) => method !== "GET");
  assert.deepEqual(writes.map(({ method, url }) => [method, new URL(url).pathname]), [
    ["DELETE", `${account}/workers/scripts/${worker.scriptName}`], ["DELETE", appPath]
  ]);
  let start = 0;
  for (const write of writes) {
    const end = provider.calls.indexOf(write);
    const checks = provider.calls.slice(start, end).map(({ url }) => new URL(url).pathname);
    for (const path of [appPath, `${appPath}/deployments`, `${appPath}/rollouts`,
      `${account}/containers/dash/applications/${container.applicationId}/instances`]) {
      assert.equal(checks.filter((entry) => entry === path).length, start === 0 ? 3 : 1, path);
    }
    start = end + 1;
  }
}

test("idle scanner cleanup binds the stopped placement and repeats the complete drain check before each deletion", async () => {
  await verifyIdleScannerCleanup(idleScannerFixture());
});

function singleBuildScannerFixture(index = 0) {
  const fixture = idleScannerFixture(index);
  const row = {
    id: "detached-singleton", name: "cf-singleton-container", assigned_at: "2026-08-01T00:03:30.000Z"
  };
  fixture.instances.durableObjects.push(row);
  fixture.seal();
  return { ...fixture, row };
}

test("idle scanner version 1 seals one detached singleton without a rollout through both deletes", async () => {
  for (const boundary of ["creation", "interior", "stop"]) {
    const fixture = singleBuildScannerFixture();
    const { app, placement, row, container } = fixture;
    if (boundary === "creation") row.assigned_at = app.created_at;
    if (boundary === "stop") row.assigned_at = placement.last_update;
    fixture.seal();
    assert.equal(container.rolloutsSha256, stagingTeardownProjectionSha256([]));
    assert.equal(container.inactiveDurableObjectsSha256, stagingTeardownProjectionSha256([
      { id: row.id, name: row.name, assignedAt: row.assigned_at }
    ]));
    await verifyIdleScannerCleanup(fixture);
  }
});

test("idle scanner version 1 rejects a mismatched singleton or incomplete drain even if sealed", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-08-01T00:30:00.000Z"));
  for (const [fault, change] of [
    ["watch", () => {}],
    ["missing name", ({ row }) => { delete row.name; }],
    ["empty name", ({ row }) => { row.name = ""; }],
    ["other name", ({ row }) => { row.name = "cf-singleton-container-2"; }],
    ["invalid id", ({ row }) => { row.id = ""; }],
    ["extra field", ({ row }) => { row.pending = false; }],
    ["second object", ({ instances, row }) => { instances.durableObjects.push({ ...row, id: "another" }); }],
    ["deployment attachment", ({ row, deployment }) => { row.deployment_id = deployment.id; }],
    ["placement attachment", ({ row, placement }) => { row.placement_id = placement.id; }],
    ["null attachment", ({ row }) => { row.deployment_id = null; }],
    ["assignment before creation", ({ row }) => { row.assigned_at = "2026-07-31T23:59:59.999999999Z"; }],
    ["assignment after stop", ({ row }) => { row.assigned_at = "2026-08-01T00:04:00.123456790Z"; }],
    ["unexpected rollout", ({ rollouts, app }) => {
      rollouts.push(containerRolloutFixture({ id: "unexpected", applicationId: app.id, index: 0 }));
    }],
    ["second version without rollout", ({ app, deployment }) => { app.version = deployment.app_version = 2; }],
    ["live instance", ({ instances }) => { instances.instances.push({ id: "live" }); }],
    ["assigned", ({ app }) => { app.health.instances.assigned = 1; }],
    ["running container", ({ placement }) => { placement.status.container_status = "running"; }],
    ["exactly 15 minutes", ({ placement }) => { placement.last_update = "2026-08-01T00:15:00.000Z"; }]
  ]) {
    const fixture = singleBuildScannerFixture(fault === "watch" ? 1 : 0);
    const { target, provider, container } = fixture;
    change(fixture);
    fixture.seal();
    const refusal = /container|placement|deployment|durable object|instance|idle|application|rollout|singleton/i;
    await assert.rejects(captureFixtureTarget(target, provider), refusal, fault);
    await assert.rejects(cloudflareFixtureAdapter(target, provider)
      .observe(container.logicalName, { phase: "before" }), refusal, fault);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

function retainedScannerHistoryFixture() {
  const fixture = idleScannerFixture();
  const { app, deployment, rollouts, instances } = fixture;
  app.version = deployment.app_version = 2;
  deployment.created_at = "2026-08-01T00:02:10.000Z";
  const rollout = containerRolloutFixture({ id: "image-rollout", applicationId: app.id, index: 0 });
  rollout.created_at = "2026-08-01T00:02:00.123456789Z";
  rollout.last_updated_at = "2026-08-01T00:02:45.000Z";
  rollout.target_version = 2;
  rollout.target_configuration = structuredClone(app.configuration);
  rollout.current_configuration = structuredClone(app.configuration);
  rollout.current_configuration.image = app.configuration.image.replace(/@sha256:[0-9a-f]{64}$/, `@sha256:${"4".repeat(64)}`);
  rollout.health = drainedApplicationHealth();
  rollout.health.instances.healthy = 1;
  const [step] = rollout.steps;
  step.started_at = "2026-08-01T00:02:05.000Z";
  step.completed_at = "2026-08-01T00:02:40.000Z";
  rollout.progress = {
    total_steps: 1, current_step: 1, updated_instances: 1, total_instances: 1,
    version_distribution: {
      target_version_instances: 1, current_version_instances: 0, target_version_percentage: 100
    }
  };
  rollouts.push(rollout);
  const row = {
    id: "detached-object", name: "completed-comparison", assigned_at: "2026-08-01T00:03:30.000Z"
  };
  instances.durableObjects.push(row);
  fixture.seal();
  return { ...fixture, rollout, row, step };
}

test("idle scanner retained history seals one completed image rollout and detached object through both deletes", async () => {
  const fixture = retainedScannerHistoryFixture();
  const { container, row } = fixture;
  assert.equal(container.inactiveDurableObjectsSha256, stagingTeardownProjectionSha256([
    { id: row.id, name: row.name, assignedAt: row.assigned_at }
  ]));
  await verifyIdleScannerCleanup(fixture);
});

test("idle scanner retained history rejects incomplete, inconsistent or live state even if sealed", async () => {
  const late = "2026-08-01T00:04:00.123456790Z";
  for (const [fault, change] of [
    ["no object", ({ instances }) => { instances.durableObjects.length = 0; }],
    ["extra object", ({ instances, row }) => { instances.durableObjects.push({ ...row, id: "another" }); }],
    ["missing name", ({ row }) => { delete row.name; }],
    ["empty name", ({ row }) => { row.name = ""; }],
    ["assignment predates application", ({ row }) => { row.assigned_at = "2026-07-31T23:59:59Z"; }],
    ["late assignment", ({ row }) => { row.assigned_at = late; }],
    ["attached deployment", ({ row, deployment }) => { row.deployment_id = deployment.id; }],
    ["attached placement", ({ row, placement }) => { row.placement_id = placement.id; }],
    ["live instance", ({ instances }) => { instances.instances.push({ id: "running" }); }],
    ["live assignment", ({ app }) => { app.health.instances.assigned = 1; }],
    ["ready", ({ placement }) => { placement.status.ready = true; }],
    ["connected", ({ placement }) => { placement.status.durable_object = "connected"; }],
    ["running", ({ placement }) => { placement.status.container_status = "running"; }],
    ["no rollout", ({ rollouts }) => { rollouts.length = 0; }],
    ["extra rollout", ({ rollouts, rollout }) => { rollouts.push({ ...rollout, id: "another" }); }],
    ["unknown rollout field", ({ rollout }) => { rollout.pending = true; }],
    ["manual", ({ rollout }) => { rollout.kind = "full_manual"; }],
    ["strategy", ({ rollout }) => { rollout.strategy = "other"; }],
    ["reverted", ({ rollout }) => { rollout.status = "reverted"; }],
    ["in progress", ({ rollout }) => { rollout.status = "progressing"; }],
    ["prior version", ({ rollout }) => { rollout.current_version = 0; }],
    ["target version", ({ rollout }) => { rollout.target_version = 3; }],
    ["later history", ({ app, deployment, rollout }) => {
      app.version = deployment.app_version = rollout.target_version = 3;
    }],
    ["unchanged digest", ({ rollout }) => { rollout.current_configuration.image = rollout.target_configuration.image; }],
    ["unsealed reference", ({ rollout }) => { rollout.current_configuration.image = "registry.test/image:latest"; }],
    ["different registry", ({ rollout }) => {
      rollout.current_configuration.image = rollout.current_configuration.image.replace("registry", "other");
    }],
    ["wrong target", ({ rollout }) => {
      rollout.target_configuration.image = rollout.target_configuration.image.replace(/3{64}$/, "5".repeat(64));
    }],
    ["non-image change", ({ rollout }) => { rollout.current_configuration.instance_type = "other"; }],
    ["historical error", ({ rollout }) => { rollout.health.errors.push({ code: "failed" }); }],
    ...Object.keys(drainedApplicationHealth().instances).map((field) =>
      [`historical ${field}`, ({ rollout }) => { rollout.health.instances[field] = field === "healthy" ? 0 : 1; }]),
    ["unreviewed step", ({ step }) => { step.extra = true; }],
    ["unreviewed step size", ({ step }) => { step.step_size.pending = 1; }],
    ["unreviewed progress", ({ rollout }) => { rollout.progress.next = 1; }],
    ["unreviewed version", ({ rollout }) => { rollout.progress.version_distribution.other = 1; }],
    ["update predates rollout", ({ rollout }) => { rollout.last_updated_at = "2026-08-01T00:01:00Z"; }],
    ["second step", ({ rollout, step }) => { rollout.steps.push({ ...step, id: 2 }); }],
    ["step status", ({ step }) => { step.status = "pending"; }],
    ["step percentage", ({ step }) => { step.step_size.percentage = 50; }],
    ["missing step start", ({ step }) => { delete step.started_at; }],
    ["step before rollout", ({ step }) => { step.started_at = "2026-08-01T00:02:00.123456788Z"; }],
    ["reversed step", ({ step }) => { step.completed_at = "2026-08-01T00:02:04Z"; }],
    ["late step", ({ step }) => { step.completed_at = late; }],
    ["late update", ({ rollout }) => { rollout.last_updated_at = late; }],
    ...["total_steps", "current_step", "updated_instances", "total_instances"].map((field) =>
      [field, ({ rollout }) => { rollout.progress[field] = 2; }]),
    ...["target_version_instances", "current_version_instances", "target_version_percentage"].map((field) =>
      [field, ({ rollout }) => { rollout.progress.version_distribution[field] = 2; }])
  ]) {
    const fixture = retainedScannerHistoryFixture();
    const { target, provider, container } = fixture;
    change(fixture);
    fixture.seal();
    const refusal = /container|placement|deployment|durable object|instance|idle|application|rollout/i;
    await assert.rejects(captureFixtureTarget(target, provider), refusal, fault);
    await assert.rejects(cloudflareFixtureAdapter(target, provider)
      .observe(container.logicalName, { phase: "before" }), refusal, fault);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("idle scanner version 1 refuses singleton drift and renewed activity before and after Worker deletion", async () => {
  await verifyIdleScannerDrift(singleBuildScannerFixture, [
    ["assignment changed", ({ row }) => { row.assigned_at = "2026-08-01T00:03:30.000000001Z"; }],
    ["object changed", ({ row }) => { row.id = "replacement-object"; }],
    ["object renamed", ({ row }) => { row.name = "other"; }],
    ["object disappeared", ({ instances }) => { instances.durableObjects.length = 0; }],
    ["object reattached", ({ row, placement }) => { row.placement_id = placement.id; }],
    ["resumed", ({ instances }) => { instances.instances.push({ id: "running" }); }]
  ]);
});

test("idle scanner retained history refuses drift or resumed work before and after Worker deletion", async () => {
  await verifyIdleScannerDrift(retainedScannerHistoryFixture, [
    ["rollout changed", ({ rollout }) => { rollout.description = "changed"; }],
    ["assignment changed", ({ row }) => { row.assigned_at = "2026-08-01T00:03:30.000000001Z"; }],
    ["object changed", ({ row }) => { row.id = "replacement-object"; }],
    ["object reattached", ({ row, placement }) => { row.placement_id = placement.id; }],
    ["history disappeared", ({ rollouts, instances }) => { rollouts.length = instances.durableObjects.length = 0; }],
    ["resumed", ({ instances }) => { instances.instances.push({ id: "running" }); }]
  ]);
});

async function verifyIdleScannerDrift(makeFixture, cases) {
  for (const [fault, change] of cases) {
    for (const afterWorker of [false, true]) {
      const fixture = makeFixture();
      const { target, provider, container } = fixture;
      const worker = target.cloudflare.workers[0];
      const adapter = cloudflareFixtureAdapter(target, provider);
      const workerBefore = await adapter.observe(worker.logicalName, { phase: "before" });
      const appBefore = await adapter.observe(container.logicalName, { phase: "before" });
      provider.state.classicWorkerRoutes = [];
      if (afterWorker) await adapter.remove(worker.logicalName, workerBefore.externalIds);
      change(fixture);
      const { logicalName } = afterWorker ? container : worker;
      const { externalIds } = afterWorker ? appBefore : workerBefore;
      await assert.rejects(adapter.remove(logicalName, externalIds),
        /changed after review|placement|quiescent|drain|idle/i, `${logicalName}: ${fault}`);
      assert.equal(provider.calls.filter(({ method }) => method !== "GET").length, afterWorker ? 1 : 0, fault);
    }
  }
}

test("idle scanner evidence refuses watch and incomplete, inconsistent or active state", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-08-01T00:30:00.000Z"));
  for (const [fault, mutate] of [
    ["watch", () => {}],
    ["account", ({ app }) => { app.account_id = "d".repeat(32); }],
    ["namespace", ({ app }) => { app.durable_objects.namespace_id = "other"; }],
    ["extra namespace", ({ app }) => { app.durable_objects.other = "hidden"; }],
    ["policy", ({ app }) => { app.scheduling_policy = "regional"; }],
    ["ceiling", ({ app }) => { app.max_instances = 2; }],
    ["instances", ({ app }) => { app.instances = 2; }],
    ["jobs", ({ app }) => { app.jobs = true; }],
    ["rollout id", ({ app }) => { app.active_rollout_id = "pending"; }],
    ["rollout", ({ rollouts, app }) => {
      rollouts.push(containerRolloutFixture({ id: "finished", applicationId: app.id, index: 0 }));
    }],
    ["errors", ({ app }) => { app.health.errors.push({ code: "error" }); }],
    ["missing errors", ({ app }) => { delete app.health.errors; }],
    ...Object.keys(drainedApplicationHealth().instances).map((field) =>
      [field, ({ app }) => { app.health.instances[field] = field === "healthy" ? 0 : 1; }]),
    ["no deployment", ({ deployments }) => { deployments.length = 0; }],
    ["extra deployment", ({ deployment, deployments }) => {
      const extra = structuredClone(deployment);
      extra.id = extra.current_placement.deployment_id = "other";
      extra.current_placement.id = "other-placement";
      deployments.push(extra);
    }],
    ["deployment type", ({ deployment }) => { deployment.type = "default"; }],
    ["unknown deployment field", ({ deployment }) => { deployment.readiness = true; }],
    ["deployment mode", ({ deployment }) => { deployment.deployment_type = "jobs"; }],
    ["deployment account", ({ deployment }) => { deployment.account_id = "d".repeat(32); }],
    ["application id", ({ deployment }) => { deployment.app_id = "other"; }],
    ["application version", ({ deployment }) => { deployment.app_version++; }],
    ["no application version", ({ deployment }) => { delete deployment.app_version; }],
    ["different image", ({ deployment }) => { deployment.image = deployment.image.replace("registry", "other"); }],
    ["no placement", ({ deployment }) => { delete deployment.current_placement; }],
    ["deployment id", ({ placement }) => { placement.deployment_id = "other"; }],
    ["deployment version", ({ placement }) => { placement.deployment_version++; }],
    ["terminating", ({ placement }) => { placement.terminate = true; }],
    ["placement health", ({ placement }) => { placement.status.health = "stopped"; }],
    ["live container", ({ placement }) => { placement.status.container_status = "running"; }],
    ["empty host", ({ placement }) => { placement.status.host = ""; }],
    ["wrong host type", ({ placement }) => { placement.status.host = 1; }],
    ["actor", ({ placement }) => { placement.durable_object_actor_id = "actor"; }],
    ["placement connection", ({ placement }) => { placement.durable_object = "connected"; }],
    ["connection", ({ placement }) => { placement.status.durable_object = "disconnected"; }],
    ["ready", ({ placement }) => { placement.status.ready = true; }],
    ["readiness field", ({ placement }) => { placement.status.ready = false; }],
    ["unknown status", ({ placement }) => { placement.status.pending = false; }],
    ["no timestamp", ({ placement }) => { delete placement.last_update; }],
    ["recent", ({ placement }) => { placement.last_update = "2026-08-01T00:16:00.000Z"; }],
    ["exactly 15 minutes", ({ placement }) => { placement.last_update = "2026-08-01T00:15:00.000Z"; }],
    ["malformed update", ({ placement }) => { placement.last_update = "invalid"; }],
    ["reversed times", ({ placement }) => { placement.last_update = "2026-08-01T00:02:30.000Z"; }],
    ["live instance", ({ instances }) => { instances.instances.push({ id: "late" }); }],
    ["inactive object", ({ instances }) => {
      instances.durableObjects.push({ id: "inactive", assigned_at: "2026-08-01T00:02:00.000Z" });
    }]
  ]) {
    const fixture = idleScannerFixture(fault === "watch" ? 1 : 0);
    const { target, provider, container } = fixture;
    mutate(fixture);
    fixture.seal();
    const refusal = /container|placement|deployment|namespace|instance|idle|application/i;
    await assert.rejects(captureFixtureTarget(target, provider), refusal, fault);
    await assert.rejects(cloudflareFixtureAdapter(target, provider)
      .observe(container.logicalName, { phase: "before" }), refusal, fault);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("idle scanner requires exact application identity, complete responses and both empty instance arrays", async () => {
  const cases = [
    ["application", "id", (body) => { body.result.id = "other"; }],
    ["application", "name", (body) => { body.result.name = "other"; }],
    ["instances", "missing instances", (body) => { delete body.result.instances; }],
    ["instances", "missing durable objects", (body) => { delete body.result.durable_objects; }]
  ];
  for (const path of ["application", "deployments", "rollouts"]) {
    cases.push(
      [path, "unconsumed cursor", (body) => { body.cursor = "more"; }],
      [path, "unreviewed pagination", (body) => { body.result_info = { total_count: 2 }; }],
      [path, "provider notice", (body) => { body.messages = [{ message: "partial" }]; }]
    );
  }
  for (const [path, fault, mutate] of cases) {
    const { target, provider, container } = idleScannerFixture();
    const suffix = `/containers/${path === "instances" ? "dash/" : ""}applications/${container.applicationId}` +
      (path === "application" ? "" : `/${path}`);
    const alter = (fetch) => async (input, init) => {
      const response = await fetch(input, init);
      if (!new URL(input).pathname.endsWith(suffix)) return response;
      const body = await fixtureResponseJson(response);
      mutate(body);
      return Response.json(body);
    };
    const refusal = /container|application|deployment|instance|durable object|rollout/i;
    await assert.rejects(captureFixtureTarget(target, {
      captureFetch: alter(provider.captureFetch)
    }), refusal, `${path} ${fault}`);
    await assert.rejects(cloudflareFixtureAdapter(target, { fetch: alter(provider.fetch) })
      .observe(container.logicalName, { phase: "before" }), refusal, `${path} ${fault}`);
    assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
  }
});

test("idle scanner cleanup refuses digest drift or renewed work before Worker and application deletion", async () => {
  for (const [fault, change] of [
    ["host changed", ({ placement }) => { placement.status.host = "host-2"; }],
    ["update changed", ({ placement }) => { placement.last_update = "2026-08-01T00:04:00.123456790Z"; }],
    ["application changed", ({ app }) => { app.updated_at = "2026-08-01T00:02:00.123456790Z"; }],
    ["resumed", ({ placement }) => { placement.status.container_status = "running"; }],
    ["instance assigned", ({ instances }) => { instances.instances.push({ id: "assigned" }); }]
  ]) {
    for (const surface of ["workers", "containers"]) {
      const fixture = idleScannerFixture();
      const { target, provider } = fixture;
      const adapter = cloudflareFixtureAdapter(target, provider);
      const { logicalName } = target.cloudflare[surface][0];
      const before = await adapter.observe(logicalName, { phase: "before" });
      provider.state.classicWorkerRoutes = [];
      change(fixture);
      await assert.rejects(adapter.remove(logicalName, before.externalIds),
        /changed after review|placement|quiescent|drain/i, `${surface}: ${fault}`);
      assert.ok(provider.calls.every(({ method }) => method === "GET"), fault);
    }
  }
});

test("deployment placement quiescence rejects running, ready, connected, and live container state", async () => {
  for (const mode of ["running", "ready", "connected", "container-running"]) {
    const target = targetManifest();
    const container = target.cloudflare.containers[0];
    const provider = fixtureProvider(target);
    const deployment = provider.state.containerDeployments.get(container.applicationId)[0];
    deployment.current_placement = {
      id: `${mode}-placement`,
      created_at: "2026-08-01T00:20:00.000Z",
      deployment_id: deployment.id,
      deployment_version: deployment.version,
      terminate: mode !== "running",
      status: {
        health: mode === "running" ? "running" : "stopped",
        ready: mode === "ready",
        durable_object: mode === "connected" ? "connected" : "disconnected",
        container_status: mode === "container-running" ? "running" : "stopped"
      }
    };
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(
      adapter.observe(container.logicalName, { phase: "before" }),
      mode === "running"
        ? /current_placement is not terminal; durable container work is not quiescent/
        : mode === "ready"
          ? /status.ready must be false before destructive drain/
          : mode === "connected"
            ? /durable object must be disconnected before destructive drain/
            : /status.container_status must be terminal/
    );
    assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
  }
});

test("a stopped, terminating, disconnected deployment placement is accepted", async () => {
  for (const containerStatus of [undefined, "stopped"]) {
    const target = targetManifest();
    const container = target.cloudflare.containers[0];
    const provider = fixtureProvider(target);
    const deployment = provider.state.containerDeployments.get(container.applicationId)[0];
    deployment.current_placement = {
      id: `stopped-placement-${containerStatus ?? "omitted"}`,
      created_at: "2026-08-01T00:20:00.000Z",
      deployment_id: deployment.id,
      deployment_version: deployment.version,
      terminate: true,
      status: {
        health: "stopped",
        ready: false,
        durable_object: "disconnected",
        ...(containerStatus === undefined ? {} : { container_status: containerStatus })
      }
    };
    container.deploymentsSha256 = sha256Bytes(serializeCanonicalEvidence(
      provider.state.containerDeployments.get(container.applicationId)
    ));
    assert.equal(
      (await cloudflareFixtureAdapter(target, provider)
        .observe(container.logicalName, { phase: "before" })).state,
      "present"
    );
    assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
  }
});

test("container instance pagination is complete, bounded, and repetition-safe", async () => {
  for (const mode of ["complete-second-page", "repeated-token", "overflow"]) {
    const target = targetManifest();
    const container = target.cloudflare.containers[0];
    const itemCount = mode === "overflow" ? 201 : 101;
    const durableObjects = Array.from({ length: itemCount }, (_, index) => ({
      id: `inactive-container-do-${String(index).padStart(3, "0")}`,
      assigned_at: "2026-08-01T00:10:00.000Z",
      name: `completed-replay-${String(index).padStart(3, "0")}`
    }));
    container.inactiveDurableObjectsSha256 = sha256Bytes(serializeCanonicalEvidence(
      normalizedInactiveContainerDurableObjects(durableObjects)
    ));
    const provider = fixtureProvider(target);
    provider.state.containerInstances.get(container.applicationId).durableObjects = durableObjects;
    if (mode === "repeated-token") {
      provider.state.containerInstanceNextTokenOverride = "instances-100";
    }
    const adapter = cloudflareFixtureAdapter(target, provider);
    if (mode === "complete-second-page") {
      const observation = await adapter.observe(container.logicalName, { phase: "before" });
      assert.equal(observation.state, "present");
      assert.equal(
        provider.calls.some((call) =>
          new URL(call.url).searchParams.get("page_token") === "instances-100"
        ),
        true
      );
    } else {
      await assert.rejects(
        adapter.observe(container.logicalName, { phase: "before" }),
        mode === "repeated-token"
          ? /invalid or repeated page token/
          : /instance pagination exceeded 2 pages/
      );
      assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
    }
  }
});

test("container instance pages require explicit arrays and exact pagination metadata before mutation", async () => {
  for (const mode of [
    "null-durable-objects",
    "wrong-durable-objects",
    "missing-result-info",
    "missing-next-page-token",
    "empty-next-page-token",
    "null-name",
    "null-deployment",
    "string-placement",
    "full-final-page"
  ]) {
    const target = targetManifest();
    const container = target.cloudflare.containers[0];
    const provider = fixtureProvider(target);
    if (mode === "full-final-page") {
      provider.state.containerInstances.get(container.applicationId).durableObjects =
        Array.from({ length: 100 }, (_, index) => ({
          id: `full-final-page-${String(index).padStart(3, "0")}`,
          assigned_at: "2026-08-01T00:10:00.000Z",
          name: `inactive-${String(index).padStart(3, "0")}`
        }));
    }
    const inactive = provider.state.containerInstances
      .get(container.applicationId).durableObjects[0];
    if (mode === "null-name") inactive.name = null;
    if (mode === "null-deployment") inactive.deployment_id = null;
    if (mode === "string-placement") inactive.placement_id = "live-placement";
    const fetchImpl = [
      "full-final-page", "null-name", "null-deployment", "string-placement"
    ].includes(mode)
      ? provider.fetch
      : async (input, init) => {
          const response = await provider.fetch(input, init);
          const url = input instanceof URL ? input : new URL(input);
          if (!url.pathname.endsWith(`/${container.applicationId}/instances`)) return response;
          const body = await fixtureResponseJson(response);
          if (mode === "null-durable-objects") body.result.durable_objects = null;
          if (mode === "wrong-durable-objects") body.result.durable_objects = {};
          if (mode === "missing-result-info") delete body.result_info;
          if (mode === "missing-next-page-token") body.result_info = {};
          if (mode === "empty-next-page-token") body.result_info.next_page_token = "";
          return new Response(JSON.stringify(body), {
            status: response.status,
            headers: { "content-type": "application/json" }
          });
        };
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target,
      credentials: exactCredentials(),
      sessionId: SESSION_ID,
      fetchImpl,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test"
    });
    await assert.rejects(
      adapter.observe(container.logicalName, { phase: "before" }),
      mode === "null-durable-objects" || mode === "wrong-durable-objects"
        ? /Durable Object page exceeds the bounded provider shape/
        : mode === "missing-result-info" || mode === "missing-next-page-token"
          ? /unsupported result_info/
          : mode === "empty-next-page-token"
            ? /invalid page token/
            : mode === "null-name"
              ? /name must be absent or bounded provider text/
              : mode === "null-deployment"
                ? /still attached to a live container deployment/
                : mode === "string-placement"
                  ? /still attached to a live container placement/
            : /full container instance page omitted a continuation token/
    );
    assert.equal(
      provider.calls.some((call) => call.method === "DELETE"),
      false,
      `${mode} must fail before mutation`
    );
  }
});

test("an omitted optional container durable_objects array canonicalizes to empty", async () => {
  const target = targetManifest();
  const container = target.cloudflare.containers[0];
  container.inactiveDurableObjectsSha256 = sha256Bytes(serializeCanonicalEvidence([]));
  const provider = fixtureProvider(target);
  provider.state.containerInstances.get(container.applicationId).durableObjects = [];
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: async (input, init) => {
      const response = await provider.fetch(input, init);
      const url = input instanceof URL ? input : new URL(input);
      if (!url.pathname.endsWith(`/${container.applicationId}/instances`)) return response;
      const body = await fixtureResponseJson(response);
      delete body.result.durable_objects;
      return new Response(JSON.stringify(body), {
        status: response.status,
        headers: { "content-type": "application/json" }
      });
    },
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  assert.equal(
    (await adapter.observe(container.logicalName, { phase: "before" })).state,
    "present"
  );
  assert.equal(provider.calls.some((call) => call.method !== "GET"), false);
});

test("a pending exact certificate resumes convergence without a second DELETE", async () => {
  const target = targetManifest();
  const dnsTarget = target.cloudflare.dns[1];
  dnsTarget.workerDomainExpectedPresent = false;
  dnsTarget.workerDomainId = null;
  dnsTarget.workerDomainCertId = null;
  dnsTarget.dnsRecords = [];
  dnsTarget.expectedPresent = true;
  dnsTarget.certificatePack = projectStagingTeardownCertificatePack(certificatePackFixture({
    id: dnsTarget.certificatePackId,
    hostname: dnsTarget.hostname,
    certificateId: null,
    status: "pending_deletion"
  }), "pending recovery certificate pack");
  dnsTarget.certificatePackSha256 = stagingTeardownProjectionSha256(
    dnsTarget.certificatePack
  );
  validateStagingTeardownTargetManifest(target, COMMIT);
  const provider = fixtureProvider(target, { certificatePollsBeforeDeleted: 1 });
  provider.state.certificates.get(dnsTarget.certificatePackId).status = "pending_deletion";
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    sleepImpl: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  const before = await adapter.observe(dnsTarget.logicalName, { phase: "before" });
  await adapter.remove(dnsTarget.logicalName, before.externalIds);
  assert.equal((await adapter.observe(dnsTarget.logicalName, { phase: "after" })).state, "absent");
  assert.equal(
    provider.calls.some((call) =>
      call.method === "DELETE" && new URL(call.url).pathname.includes("/certificate_packs/")
    ),
    false
  );
});

test("a surviving container remains exact and removable after its Worker is absent", async () => {
  const target = targetManifest();
  const worker = target.cloudflare.workers[0];
  markWorkerTargetAbsent(worker);
  const container = target.cloudflare.containers[0];
  validateStagingTeardownTargetManifest(target, COMMIT);
  const provider = fixtureProvider(target);
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  const before = await adapter.observe(container.logicalName, { phase: "before" });
  await adapter.remove(container.logicalName, before.externalIds);
  assert.equal((await adapter.observe(container.logicalName, { phase: "after" })).state, "absent");

  const mismatchedTarget = targetManifest();
  const mismatchedProvider = fixtureProvider(mismatchedTarget);
  mismatchedProvider.state.containers.get(container.applicationId).durable_objects.namespace_id = "other-namespace";
  const mismatched = createCloudflareStagingTeardownAdapter({
    manifest: mismatchedTarget,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: mismatchedProvider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  await assert.rejects(
    mismatched.observe(container.logicalName, { phase: "before" }),
    /container Durable Object namespace id does not match/
  );
});

test("an orphan Durable Object namespace fails closed for manual tombstone escalation", async () => {
  const target = targetManifest();
  const worker = target.cloudflare.workers[0];
  markWorkerTargetAbsent(worker);
  validateStagingTeardownTargetManifest(target, COMMIT);
  const provider = fixtureProvider(target);
  provider.state.durableObjects.set("orphan-scanner-namespace", {
    id: "orphan-scanner-namespace",
    class: worker.durableObjectClassName,
    script: worker.scriptName
  });
  const adapter = createCloudflareStagingTeardownAdapter({
    manifest: target,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async () => undefined,
    apiBaseUrl: "https://api.cloudflare.test"
  });
  await assert.rejects(
    adapter.observe(worker.logicalName, { phase: "before" }),
    /Worker is absent but its exact Durable Object namespace remains/
  );
  assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
});

test("a scriptless Durable Object namespace is ambiguous and refuses absent-Worker proof", async () => {
  const target = targetManifest();
  const worker = target.cloudflare.workers[0];
  markWorkerTargetAbsent(worker);
  validateStagingTeardownTargetManifest(target, COMMIT);
  const provider = fixtureProvider(target);
  provider.state.durableObjects.set("ambiguous-scriptless-namespace", {
    id: "ambiguous-scriptless-namespace",
    class: worker.durableObjectClassName
  });
  const adapter = cloudflareFixtureAdapter(target, provider);
  await assert.rejects(
    adapter.observe(worker.logicalName, { phase: "before" }),
    /ambiguous ownership because its script identity is absent/
  );
  assert.equal(provider.calls.some((call) => call.method === "DELETE"), false);
});

function scannerOnlyTarget(runnerPresent = false) {
  const target = targetManifest();
  const absent = stagingTeardownTargetManifestTemplate({
    stagingSourceCommit: COMMIT, accountId: ACCOUNT, zoneId: ZONE
  });
  for (const family of ["workers", "dns", "containers", "buckets", "credentialSets"]) {
    target.cloudflare[family][1] = absent.cloudflare[family][1];
  }
  if (!runnerPresent) target.github = absent.github;
  return target;
}

async function checkHostedCapture({ githubSha, runnerPresent, registration, expectedTokenScope }) {
  const target = scannerOnlyTarget(runnerPresent);
  const provider = fixtureProvider(target, { compactComputePages: true });
  const credentials = exactCredentials();
  delete credentials.githubRunnerAdminTokenProvider;
  const targetManifestSha256 = sha256Bytes(serializeCanonicalEvidence(target));
  const start = Date.parse("2026-08-01T12:00:00.000Z");
  let tick = 0;
  let revoked = false;
  const { receipt, manifest } = await captureHostedStagingTeardownEvidence({
    environment: {
      githubSha,
      stagingSourceCommit: COMMIT,
      providerKind: STAGING_TEARDOWN_COMPOSITE_ADAPTER_KIND,
      targetManifest: target,
      targetManifestSha256,
      cloudflareAccountId: ACCOUNT,
      cloudflareZoneId: ZONE,
      credentials,
      githubApp: {
        clientId: "Iv1.stagingteardownclient",
        privateKey: generateKeyPairSync("rsa", { modulusLength: 2048 })
          .privateKey.export({ format: "pem", type: "pkcs8" })
      }
    },
    persistRaw: async () => {},
    randomUUID: () => SESSION_ID,
    now: () => new Date(start + tick++),
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      if (url.host === "api.github.com") {
        const owner = { login: "iAnonymous3000" };
        if (url.pathname === "/repos/iAnonymous3000/site-behavior-lab/installation") {
          return Response.json({
            id: 7, account: owner, repository_selection: "selected",
            permissions: { administration: registration }, suspended_at: null
          });
        }
        if (url.pathname === "/app/installations/7/access_tokens") {
          assert.deepEqual(JSON.parse(init.body), {
            repositories: ["site-behavior-lab"], permissions: { administration: expectedTokenScope }
          });
          return Response.json({
            token: TOKENS.github, repository_selection: "selected",
            permissions: { administration: expectedTokenScope },
            expires_at: new Date(start + 3_600_000).toISOString(),
            repositories: [{ id: 42, name: "site-behavior-lab", full_name: target.github.repository, owner }]
          }, { status: 201 });
        }
        if (url.pathname === "/installation/token" && init.method === "DELETE") {
          revoked = true;
          return new Response(null, { status: 204 });
        }
        if (!runnerPresent) assert.equal(init.method, "GET");
      }
      url.hostname = url.hostname.replace(/\.com$/, ".test");
      return provider.fetch(url, init);
    }
  });
  assert.ok(revoked);
  assert.equal(provider.state.runner, null);
  assert.equal(receipt.stagingSourceCommit, COMMIT);
  assert.equal(manifest.stagingSourceCommit, COMMIT);
  assert.equal(manifest.targetManifestSha256, targetManifestSha256);
  assert.equal(receipt.inventory.before.filter(entry => entry.state === "present").length, runnerPresent ? 7 : 6);
  assert.equal(receipt.inventory.after.length, 12);
  assert.ok(receipt.inventory.after.every(entry => entry.state === "absent"));
  assert.ok(provider.calls.every(({ url }) => !new URL(url).pathname.includes("/certificate_packs")));
  const deletes = provider.calls.filter(({ method }) => method === "DELETE")
    .map(({ url }) => new URL(url).pathname);
  const route = deletes.indexOf(`/client/v4/zones/${ZONE}/workers/routes/${target.cloudflare.dns[0].workerRoute.id}`);
  const dns = deletes.indexOf(`/client/v4/zones/${ZONE}/dns_records/dns-scanner`);
  const worker = deletes.indexOf(`/client/v4/accounts/${ACCOUNT}/workers/scripts/${target.cloudflare.workers[0].scriptName}`);
  assert.ok(route >= 0 && route < dns && dns < worker);
}

test("a separate scanner build inventories the absent runner with a read-only App", async () => {
  await checkHostedCapture({
    githubSha: "e".repeat(40), runnerPresent: false, registration: "read", expectedTokenScope: "read"
  });
});

test("same-commit inventory downscopes a write-capable App when no runner is approved", async () => {
  await checkHostedCapture({
    githubSha: COMMIT, runnerPresent: false, registration: "write", expectedTokenScope: "read"
  });
});

test("same-commit capture may remove the exact approved runner with a write token", async () => {
  await checkHostedCapture({
    githubSha: COMMIT, runnerPresent: true, registration: "write", expectedTokenScope: "write"
  });
});

test("teardown checks exact absence even when a provider acknowledges deletion", async () => {
  for (const [fault, reason] of [
    ["record", "DNS record DELETE returned 404 but the exact reviewed record remains"],
    ["domain", "Worker domain is not exactly absent after its deletion response"],
    ["certificate", "certificate deletion timed out"],
    ["container", "container deletion timed out"],
    ["missing", "disappeared before deletion without deletion of its exact associated Worker in this session"]
  ]) {
    const target = targetManifest();
    const isContainer = fault === "container" || fault === "missing";
    const entry = isContainer ? target.cloudflare.containers[0] : target.cloudflare.dns[fault === "record" ? 0 : 1];
    if (isContainer) markWorkerTargetAbsent(target.cloudflare.workers[0]);
    if (fault === "certificate") {
      entry.certificatePackId = "cert-pack-watch";
      entry.certificateHosts = [entry.hostname];
    }
    const provider = fixtureProvider(target, { certificatePollsBeforeDeleted: 100 });
    const adapter = cloudflareFixtureAdapter(target, {
      fetch: async (input, init) => {
        const url = new URL(input);
        if (init.method === "DELETE") {
          if (fault === "record" && url.pathname.includes("/dns_records/")) {
            return Response.json({ success: false, errors: [{ code: 1000 }], result: null }, { status: 404 });
          }
          if ((fault === "domain" && url.pathname.includes("/workers/domains/")) || fault === "container") {
            return Response.json({ success: true, errors: [], ...(isContainer ? { result: {} } : {}) });
          }
        }
        return provider.fetch(input, init);
      }
    });
    const before = await adapter.observe(entry.logicalName, { phase: "before" });
    if (fault === "missing") provider.state.containers.delete(entry.applicationId);
    await assert.rejects(adapter.remove(entry.logicalName, before.externalIds), { message: `${entry.logicalName} ${reason}` }, fault);
  }
});

test("staging cleanup refuses to remove a bucket that retains an object after a successful delete response", async () => {
  const key = "reports/one.json";
  const { target, bucket, provider, direct } = isolatedBucketFixture("wnam", [stagingObject(key, 1)]);
  const adapter = cloudflareFixtureAdapter(target, {
    fetch: (input, init) => {
      if (init.method === "DELETE" && new URL(input).pathname.startsWith(`${direct}/objects/`)) {
        return Promise.resolve(Response.json({ success: true, errors: [], result: { key } }));
      }
      return provider.fetch(input, init);
    }
  });
  const before = await adapter.observe(bucket.logicalName, { phase: "before" });
  await assert.rejects(adapter.remove(bucket.logicalName, before.externalIds),
    { message: `${bucket.logicalName} R2 bucket is not empty after allowlisted deletions` });
  assert.ok(provider.state.buckets.has(bucket.bucketName));
});

test("the exact composite adapter tears down all twelve resources with bounded pagination", async () => {
  const target = targetManifest();
  const provider = fixtureProvider(target);
  const rawNames = new Set();
  const adapter = createCompositeStagingTeardownProviderAdapter({
    targetManifest: target,
    trustedCommit: COMMIT,
    trustedCloudflareAccountId: ACCOUNT,
    trustedCloudflareZoneId: ZONE,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    fetchImpl: provider.fetch,
    persistRaw: async (name, bytes) => {
      assert.equal(rawNames.has(name), false, `private raw response name repeated: ${name}`);
      assert.ok(bytes instanceof Uint8Array && bytes.byteLength >= 0);
      rawNames.add(name);
    },
    cloudflareApiBaseUrl: "https://api.cloudflare.test",
    githubApiBaseUrl: "https://api.github.test"
  });
  assert.equal(adapter.kind, STAGING_TEARDOWN_COMPOSITE_ADAPTER_KIND);

  // Snapshot the non-target universe before anything destructive happens.
  const nonTargetBefore = {
    r2OperatorTokenId: provider.state.r2OperatorToken?.id,
    additionalAccountTokens: provider.state.additionalAccountTokens.length,
    r2OperatorTokenName: provider.state.r2OperatorToken?.name
  };
  assert.ok(
    nonTargetBefore.r2OperatorTokenId !== undefined,
    "the fixture must contain non-target resources for this assertion to mean anything"
  );

  let tick = 0;
  const transcript = await runStagingTeardown({
    adapter,
    resources: STAGING_RESOURCE_CONTRACT,
    session: { id: SESSION_ID },
    stagingSourceCommit: COMMIT,
    now: () => new Date(Date.parse("2026-08-01T12:00:00.000Z") + tick++).toISOString()
  });
  assert.ok(transcript.inventory.before.every((entry) => entry.state === "present"));
  assert.ok(transcript.inventory.after.every((entry) => entry.state === "absent"));
  assert.equal(transcript.inventory.actions.length, 12);
  assert.deepEqual(
    provider.calls
      .filter(({ headers }) => headers.authorization === `Bearer ${TOKENS.deployHooks}`)
      .map(({ method, url }) => `${method} ${url}`).sort(),
    target.cloudflare.workers.flatMap(({ scriptName }) => {
      const request = `GET https://api.cloudflare.test/client/v4/accounts/${ACCOUNT}/builds/workers/${scriptName}/deploy_hooks`;
      return [request, request];
    }).sort(),
    "only initial and pre-delete deploy-hook reads for the two reviewed scripts may use this token"
  );
  assert.ok(rawNames.size > 60, "every paginated/read/delete provider response should reach the private sink");
  assert.equal(provider.state.workers.size, 0);
  assert.equal(provider.state.domains.size, 0);
  assert.deepEqual(provider.state.classicWorkerRoutes, []);
  assert.equal(provider.state.dnsRecords.size, 0);
  assert.equal(provider.state.containers.size, 0);
  assert.equal(provider.state.buckets.size, 0);
  assert.equal(provider.state.credentials.size, 0);

  // The target maps emptying says the manifest was torn down. It says nothing
  // about what ELSE was touched, and "deletes only what the manifest names" is
  // the property this lane exists to guarantee. Compare the non-target universe
  // against what existed before, independently of the fixture's 404s: if those
  // are ever relaxed, a stray delete still fails here.
  assert.equal(
    provider.state.r2OperatorToken?.id,
    nonTargetBefore.r2OperatorTokenId,
    "the protected R2 operator token must survive the teardown"
  );
  assert.equal(
    provider.state.r2OperatorToken?.name,
    nonTargetBefore.r2OperatorTokenName,
    "the protected R2 operator token must survive intact, not merely by id"
  );
  assert.equal(provider.state.runner, null);

  const deletePaths = provider.calls
    .filter((call) => call.method === "DELETE")
    .map((call) => new URL(call.url).pathname);
  assert.ok(deletePaths.some((value) => value.endsWith("/dns_records/dns-scanner")));
  assert.ok(deletePaths.some((value) => value.endsWith("/dns_records/dns-watch")));
  assert.ok(deletePaths.some((value) => value.endsWith("/objects/reports/a%20b%25.json")));
  assert.ok(deletePaths.some((value) => value.endsWith("/objects/reports/%E8%B3%87%E6%96%99%3F%23.json")));
  assert.ok(deletePaths.some((value) => value.endsWith("/objects/reports/%252e%252e/literal%3F%23")));
  const bucketInventoryCalls = provider.calls.filter((call) =>
    new URL(call.url).pathname.endsWith("/r2/buckets")
  );
  assert.deepEqual(
    bucketInventoryCalls.map((call) => call.headers["cf-r2-jurisdiction"]),
    ["default", "default", "default", "default"],
    "inventory the default jurisdiction once before, twice at remove-check and once after"
  );

  const receipt = buildStagingTeardownEvidence({
    sourceBytes: Buffer.from(serializeCanonicalEvidence({
      ...transcript,
      targetManifestSha256: sha256Bytes(serializeCanonicalEvidence(target))
    }), "utf8")
  });
  assert.equal(receipt.stagingSourceCommit, COMMIT);
  assert.equal(
    receipt.targetManifestSha256,
    sha256Bytes(serializeCanonicalEvidence(target))
  );
});

function fixtureProvider(target, {
  cascadeDns = false, certificatePollsBeforeDeleted = 0, compactComputePages = false
} = {}) {
  const accountZones = [
    {
      id: target.cloudflare.zoneId,
      name: "sitebehavior.org",
      type: "full",
      status: "active",
      account: { id: target.cloudflare.accountId, name: "fixture account" }
    },
    {
      id: "d".repeat(32),
      name: "staging.internal",
      type: "internal",
      account: { id: target.cloudflare.accountId, name: "fixture account" }
    }
  ];
  const state = {
    workers: new Set(
      target.cloudflare.workers.filter((entry) => entry.expectedPresent).map((entry) => entry.scriptName)
    ),
    pipelineSinks: [],
    slurperJobs: [],
    slurperResponse: (jobs) => ({ success: true, errors: [], result: jobs }),
    additionalAccountTokens: [],
    permissionGroups: r2WriterPermissionGroups(),
    workerGraphs: new Map(target.cloudflare.workers.flatMap((entry) =>
      entry.expectedPresent
        ? [[entry.workerId, {
            id: entry.workerId,
            name: entry.scriptName,
            references: {
              dispatch_namespace_outbounds: [],
              domains: [],
              durable_objects: [{
                worker_id: entry.workerId,
                worker_name: entry.scriptName,
                namespace_id: entry.durableObjectNamespaceId,
                namespace_name: `${entry.scriptName}-namespace`
              }],
              queues: [],
              workers: []
            },
            tail_consumers: [],
            subdomain: { enabled: false, previews_enabled: false }
          }]]
        : []
    )),
    workerScripts: new Map(target.cloudflare.workers.flatMap((entry, index) =>
      entry.expectedPresent
        ? [[entry.scriptName, {
            id: entry.scriptName,
            etag: entry.latestScriptEtag,
            created_on: entry.createdOn,
            modified_on: entry.modifiedOn,
            migration_tag: `durable-replay-${index}`
          }]]
        : []
    )),
    workerVersionSettings: new Map(target.cloudflare.workers.flatMap((entry, index) =>
      entry.expectedPresent
        ? [[entry.scriptName, fixtureWorkerVersionSettings(entry, index)]]
        : []
    )),
    workerScriptSettings: new Map(target.cloudflare.workers.flatMap((entry, index) =>
      entry.expectedPresent
        ? [[entry.scriptName, fixtureWorkerScriptSettings(index)]]
        : []
    )),
    workerSecrets: new Map(target.cloudflare.workers.flatMap((entry, index) =>
      entry.expectedPresent
        ? [[entry.scriptName, index === 0
            ? [{ name: "SITE_BEHAVIOR_LAB_DURABLE_REPLAY_FAULT_TOKEN", type: "secret_text" }]
            : []]]
        : []
    )),
    workerVersions: new Map(target.cloudflare.workers.flatMap((entry, index) =>
      entry.expectedPresent
        ? [[entry.scriptName, fixtureWorkerVersions(entry, index)]]
        : []
    )),
    workerDeployments: new Map(target.cloudflare.workers.flatMap((entry, index) =>
      entry.expectedPresent
        ? [[entry.scriptName, fixtureWorkerDeployments(index)]]
        : []
    )),
    externalWorkerReferences: [],
    classicWorkerRoutes: target.cloudflare.dns[0].workerRoute === null
      ? []
      : [{ ...target.cloudflare.dns[0].workerRoute, zoneId: target.cloudflare.zoneId }],
    accountZones,
    emailRulesByZone: new Map(accountZones.map((zone) => [zone.id, []])),
    emailCatchAllByZone: new Map(accountZones.map((zone, index) => [zone.id, {
      id: `catch-all-${index}`,
      enabled: false,
      matchers: [index === 0
        ? { type: "all" }
        : { type: "all", field: null, value: "" }],
      actions: [index === 0
        ? { type: "drop", value: [] }
        : { type: "drop" }],
      source: "api"
    }])),
    workerBuildTriggers: [],
    workerBuildDeployHooks: [],
    denyDeployHooks: false,
    workerBuildExecutions: new Map(target.cloudflare.workers.flatMap((entry) =>
      entry.expectedPresent ? [[entry.workerId, []]] : []
    )),
    eventSubscriptions: [],
    cronSchedules: [],
    tailProducers: [],
    workersDevEnabled: false,
    durableObjects: new Map(target.cloudflare.workers.flatMap((entry) =>
      entry.expectedPresent
        ? [[entry.durableObjectNamespaceId, {
            id: entry.durableObjectNamespaceId,
            class: entry.durableObjectClassName,
            script: entry.scriptName
          }]]
        : []
    )),
    domains: new Map(target.cloudflare.dns.flatMap((entry) =>
      entry.workerDomainExpectedPresent
        ? [[entry.workerDomainId, {
            id: entry.workerDomainId,
            hostname: entry.hostname,
            service: entry.workerName,
            cert_id: entry.workerDomainCertId,
            zone_id: target.cloudflare.zoneId,
            zone_name: "sitebehavior.org"
          }]]
        : []
    )),
    dnsRecords: new Map(target.cloudflare.dns.flatMap((entry) =>
      entry.dnsRecords.map((record) => [record.id, providerDnsRecord(record)])
    )),
    certificates: new Map(target.cloudflare.dns.flatMap((entry) =>
      entry.certificatePackId === null
        ? []
        : [[entry.certificatePackId, {
            ...certificatePackFixture({
              id: entry.certificatePackId,
              hostname: entry.hostname,
              certificateId: entry.workerDomainCertId
            }),
            pollsRemaining: certificatePollsBeforeDeleted
          }]]
    )),
    containers: new Map(target.cloudflare.containers.flatMap((entry, index) => {
      if (!entry.expectedPresent) return [];
      const fixture = containerFixtureFacts({
        applicationId: entry.applicationId,
        applicationName: entry.applicationName,
        namespaceId: entry.durableObjectNamespaceId,
        index
      });
      return [[entry.applicationId, fixture.application]];
    })),
    containerDeployments: new Map(target.cloudflare.containers.flatMap((entry, index) => {
      if (!entry.expectedPresent) return [];
      const fixture = containerFixtureFacts({
        applicationId: entry.applicationId,
        applicationName: entry.applicationName,
        namespaceId: entry.durableObjectNamespaceId,
        index
      });
      return [[entry.applicationId, fixture.deployments]];
    })),
    containerRollouts: new Map(target.cloudflare.containers.flatMap((entry, index) => {
      if (!entry.expectedPresent) return [];
      const fixture = containerFixtureFacts({
        applicationId: entry.applicationId,
        applicationName: entry.applicationName,
        namespaceId: entry.durableObjectNamespaceId,
        index
      });
      return [[entry.applicationId, fixture.rollouts]];
    })),
    containerInstances: new Map(target.cloudflare.containers.flatMap((entry, index) => {
      if (!entry.expectedPresent) return [];
      const fixture = containerFixtureFacts({
        applicationId: entry.applicationId,
        applicationName: entry.applicationName,
        namespaceId: entry.durableObjectNamespaceId,
        index
      });
      return [[entry.applicationId, {
        instances: [],
        durableObjects: fixture.inactiveDurableObjects
      }]];
    })),
    containerInstanceNextTokenOverride: null,
    buckets: new Map(target.cloudflare.buckets.flatMap((entry) =>
      entry.expectedPresent
        ? [[entry.bucketName, {
            name: entry.bucketName,
            creation_date: entry.expectedCreationDate,
            jurisdiction: entry.expectedJurisdiction,
            location: entry.expectedLocation,
            storage_class: entry.expectedStorageClass,
            lifecycleRules: structuredClone(entry.expectedLifecycleRules),
            corsRules: [],
            lockRules: [],
            eventQueues: [],
            customDomains: [],
            managedDomain: {
              bucketId: entry.managedDomainBucketId,
              domain: entry.managedDomainDomain,
              enabled: false
            },
            sippy: { enabled: false },
            catalog: false,
            objects: new Map(entry.objects.map((object) => [object.key, providerObject(object)]))
          }]]
        : []
    )),
    credentials: new Map(target.cloudflare.credentialSets.flatMap((entry) =>
      entry.expectedPresent
        ? [[entry.tokenId, {
            id: entry.tokenId,
            name: entry.tokenName,
            policies: entry.expectedPolicies,
            status: "active"
          }]]
        : []
    )),
    r2OperatorToken: {
      id: R2_OPERATOR_TOKEN_ID,
      name: "protected-staging-teardown-r2-operator",
      policies: [{
        effect: "allow",
        permission_groups: [{
          id: R2_STORAGE_WRITE_PERMISSION_GROUP_ID,
          name: "Workers R2 Storage Write"
        }],
        resources: {
          [`com.cloudflare.api.account.${ACCOUNT}`]: {
            "com.cloudflare.edge.r2.bucket.*": "*"
          }
        }
      }],
      status: "active"
    },
    runner: target.github.runner.expectedPresent
      ? {
          id: target.github.runner.id,
          name: target.github.runner.name,
          busy: false,
          status: "offline",
          labels: target.github.runner.labels.map((name) => ({ name }))
        }
      : null
  };
  const calls = [];

  function cf(result, resultInfo = undefined, status = 200) {
    return new Response(
      JSON.stringify({
        success: status < 400,
        errors: status < 400 ? [] : [{ code: 1000 }],
        result,
        ...(resultInfo === undefined ? {} : { result_info: resultInfo })
      }),
      { status, headers: { "content-type": "application/json" } }
    );
  }
  function cfNoResult(status = 200) {
    return new Response(
      JSON.stringify({ success: status < 400, errors: status < 400 ? [] : [{ code: 1000 }] }),
      { status, headers: { "content-type": "application/json" } }
    );
  }
  function cfError(code, message, status = 404) {
    return new Response(
      JSON.stringify({
        success: false,
        errors: [{ code, message }],
        messages: [],
        result: null
      }),
      { status, headers: { "content-type": "application/json" } }
    );
  }
  function noContent() {
    return new Response(null, { status: 204 });
  }
  function expectedToken(pathname, host, method, capture) {
    if (host === "api.github.test") return TOKENS.github;
    if (!capture && method === "GET" && target.cloudflare.workers.some(({ scriptName }) =>
      pathname === `/client/v4/accounts/${ACCOUNT}/builds/workers/${scriptName}/deploy_hooks`
    )) return TOKENS.deployHooks;
    if (
      pathname.endsWith("/workers/scripts") ||
      /\/workers\/scripts\/[^/]+\/deployments$/.test(pathname) ||
      /\/workers\/scripts\/[^/]+\/versions\/[^/]+$/.test(pathname) ||
      pathname.includes("/pipelines/v1/sinks")
    ) {
      return TOKENS.observation;
    }
    if (
      method === "GET" &&
      (
        pathname.endsWith("/workers/scripts-search") ||
        pathname.endsWith("/workers/scripts") ||
        /\/workers\/scripts\/[^/]+\/(?:settings|script-settings|secrets|deployments)$/.test(pathname) ||
        /\/workers\/scripts\/[^/]+\/versions(?:\/[^/]+)?$/.test(pathname)
      )
    ) return TOKENS.observation;
    if (pathname.endsWith("/tokens/verify") || pathname.includes("/slurper/jobs")) {
      return TOKENS.r2;
    }
    if (/^\/client\/v4\/zones\/[^/]+(?:\/workers\/routes)?$/.test(pathname)) {
      return capture ? TOKENS.dns : TOKENS.observation;
    }
    if (/\/workers\/routes\/[^/]+$/.test(pathname)) return TOKENS.dns;
    if (
      pathname.includes("/r2-catalog") ||
      pathname === "/client/v4/zones" ||
      pathname.includes("/email/routing/") ||
      pathname.includes("/event_subscriptions/subscriptions") ||
      pathname.includes("/builds/workers/")
    ) {
      return TOKENS.observation;
    }
    if (pathname.includes("/r2/")) return TOKENS.r2;
    if (pathname.includes("/tokens")) return TOKENS.admin;
    if (pathname.includes("/dns_records") || pathname.includes("/certificate_packs")) return TOKENS.dns;
    return TOKENS.compute;
  }

  async function fetch(input, init, capture = false) {
    const url = input instanceof URL ? input : new URL(input);
    const method = init?.method ?? "GET";
    calls.push({ url: url.href, method, headers: { ...init.headers } });
    if (capture) assert.equal(method, "GET");
    assert.equal(init.headers.authorization, `Bearer ${expectedToken(url.pathname, url.host, method, capture)}`);

    if (url.host === "api.github.test") {
      if (method === "DELETE") {
        assert.equal(url.pathname, "/repos/iAnonymous3000/site-behavior-lab/actions/runners/42");
        state.runner = null;
        return noContent();
      }
      const dummies = Array.from({ length: 100 }, (_, index) => ({
        id: 1000 + index,
        name: `unrelated-${index}`,
        busy: false,
        status: "offline",
        labels: []
      }));
      const all = state.runner === null ? dummies : [...dummies, state.runner];
      const page = Number(url.searchParams.get("page"));
      return new Response(JSON.stringify({
        total_count: all.length,
        runners: page === 1 ? all.slice(0, 100) : all.slice(100)
      }), { headers: { "content-type": "application/json" } });
    }

    const pathname = url.pathname;
    if (
      pathname.includes("/r2/buckets") ||
      pathname.includes("/event_notifications/r2/")
    ) {
      assert.equal(init.headers["cf-r2-jurisdiction"], "default");
      const account = `/client/v4/accounts/${ACCOUNT}`;
      const list = `${account}/r2/buckets`;
      if (pathname !== list) {
        assert.ok(target.cloudflare.buckets.some(({ bucketName }) =>
          pathname === `${list}/${bucketName}` ||
          pathname.startsWith(`${list}/${bucketName}/`) ||
          pathname === `${account}/event_notifications/r2/${bucketName}/configuration`
        ), "every targeted R2 request must use the sealed account and bucket name");
      }
    }
    if (
      method === "GET" &&
      pathname.endsWith(`/accounts/${ACCOUNT}/event_subscriptions/subscriptions`)
    ) {
      assert.equal(url.searchParams.get("per_page"), "100");
      const page = Number(url.searchParams.get("page"));
      const pageValues = state.eventSubscriptions.slice((page - 1) * 100, page * 100);
      return cf(structuredClone(pageValues), {
        count: pageValues.length,
        page,
        per_page: 100,
        total_count: state.eventSubscriptions.length,
        total_pages: state.eventSubscriptions.length === 0
          ? 0
          : Math.ceil(state.eventSubscriptions.length / 100)
      });
    }
    if (method === "GET" && pathname.endsWith("/pipelines/v1/sinks")) {
      assert.equal(url.searchParams.get("per_page"), "100");
      const page = Number(url.searchParams.get("page"));
      const pageSinks = state.pipelineSinks.slice((page - 1) * 100, page * 100);
      return cf(structuredClone(pageSinks), {
        count: pageSinks.length,
        page,
        per_page: 100,
        total_count: state.pipelineSinks.length
      });
    }
    if (method === "GET" && pathname.endsWith("/slurper/jobs")) {
      assert.equal(url.searchParams.get("limit"), "50");
      const offset = Number(url.searchParams.get("offset"));
      return Response.json(state.slurperResponse(state.slurperJobs.slice(offset, offset + 50)));
    }
    if (method === "GET" && pathname.endsWith("/tokens/verify")) {
      return cf({ id: state.r2OperatorToken.id, status: state.r2OperatorToken.status });
    }
    const workerBuildList = pathname.match(
      /\/builds\/workers\/([^/]+)\/(triggers|deploy_hooks)$/
    );
    if (method === "GET" && workerBuildList) {
      assert.equal(url.search, "", "Worker Builds attachment endpoints are unpaginated");
      if (workerBuildList[2] === "deploy_hooks" && state.denyDeployHooks) {
        return cfError(10000, "deploy-hook inventory denied", 403);
      }
      const values = workerBuildList[2] === "triggers"
        ? state.workerBuildTriggers
        : state.workerBuildDeployHooks;
      return cf(values, values.length === 0
        ? {
            count: 0, total_count: 0, total_pages: 0,
            ...(workerBuildList[2] === "deploy_hooks" ? { page: 1, per_page: 50 } : {})
          }
        : undefined);
    }
    const workerBuildExecutions = pathname.match(
      /\/builds\/workers\/([^/]+)\/builds$/
    );
    if (method === "GET" && workerBuildExecutions) {
      assert.equal(url.searchParams.get("per_page"), "200");
      const page = Number(url.searchParams.get("page"));
      const workerId = decodeURIComponent(workerBuildExecutions[1]);
      const values = state.workerBuildExecutions.get(workerId);
      assert.ok(values, "Worker Builds execution inventory requires a present immutable Worker");
      const pageValues = values.slice((page - 1) * 200, page * 200);
      return cf(structuredClone(pageValues), {
        count: pageValues.length,
        page,
        per_page: 200,
        total_count: values.length,
        total_pages: values.length === 0 ? 0 : Math.ceil(values.length / 200)
      });
    }
    if (method === "GET" && pathname === "/client/v4/zones") {
      assert.equal(url.searchParams.get("account.id"), target.cloudflare.accountId);
      assert.equal(url.searchParams.get("per_page"), "5");
      assert.equal(url.searchParams.has("type"), false, "internal Zones must not be filtered out");
      assert.equal(url.searchParams.has("status"), false, "inactive account Zones must not be filtered out");
      const page = Number(url.searchParams.get("page"));
      const pageValues = state.accountZones.slice((page - 1) * 5, page * 5);
      return cf(pageValues, {
        count: pageValues.length,
        page,
        per_page: 5,
        total_count: state.accountZones.length,
        total_pages: state.accountZones.length === 0
          ? 0
          : Math.ceil(state.accountZones.length / 5)
      });
    }
    const emailCatchAll = pathname.match(
      /\/zones\/([^/]+)\/email\/routing\/rules\/catch_all$/
    );
    if (method === "GET" && emailCatchAll) {
      const zoneId = decodeURIComponent(emailCatchAll[1]);
      const value = state.emailCatchAllByZone.get(zoneId);
      assert.ok(value, "catch-all inventory requires a known account Zone");
      return cf(value);
    }
    const emailRules = pathname.match(
      /\/zones\/([^/]+)\/email\/routing\/rules$/
    );
    if (method === "GET" && emailRules) {
      assert.equal(url.searchParams.get("per_page"), "50");
      const zoneId = decodeURIComponent(emailRules[1]);
      const values = state.emailRulesByZone.get(zoneId);
      assert.ok(values, "Email Routing inventory requires a known account Zone");
      const page = Number(url.searchParams.get("page"));
      const pageValues = values.slice((page - 1) * 50, page * 50);
      return cf(pageValues, {
        count: pageValues.length,
        page,
        per_page: 50,
        total_count: values.length,
        total_pages: values.length === 0 ? 0 : Math.ceil(values.length / 50)
      });
    }
    if (method === "GET" && pathname === `/client/v4/zones/${ZONE}`) {
      return cf(state.accountZones.find((zone) => zone.id === ZONE));
    }
    const zoneWorkerRoutes = pathname.match(/\/zones\/([^/]+)\/workers\/routes(?:\/([^/]+))?$/);
    if (zoneWorkerRoutes) {
      const zoneId = decodeURIComponent(zoneWorkerRoutes[1]);
      assert.ok(
        state.accountZones.some((zone) => zone.id === zoneId),
        "classic Worker routes inventory requires a known account Zone"
      );
      assert.equal(url.search, "", "route inventory must use the single-page endpoint");
      const routes = state.classicWorkerRoutes
        .filter((route) => route.zoneId === zoneId)
        .map(({ zoneId: _zone, ...route }) => route);
      const routeId = zoneWorkerRoutes[2];
      if (routeId === undefined) {
        assert.equal(method, "GET");
        return cf(routes);
      }
      assert.equal(zoneId, ZONE);
      const route = routes.find((entry) => entry.id === routeId);
      if (!route) return cf(null, undefined, 404);
      if (method === "GET") return cf(route);
      assert.equal(method, "DELETE");
      state.classicWorkerRoutes = state.classicWorkerRoutes.filter((entry) =>
        entry.zoneId !== zoneId || entry.id !== routeId
      );
      return cf({ id: routeId });
    }
    if (method === "GET" && pathname.endsWith("/workers/durable_objects/namespaces")) {
      const values = [...state.durableObjects.values()];
      if (compactComputePages) {
        assert.equal(url.search, "?per_page=100&page=1");
        return Response.json({
          success: true, errors: null, result: values,
          result_info: { page: 1, per_page: 100, count: values.length, total_count: values.length }
        });
      }
      return cf(values, {
        count: values.length,
        page: 1,
        per_page: 100,
        total_count: values.length,
        total_pages: values.length === 0 ? 0 : 1
      });
    }
    if (method === "GET" && pathname.endsWith("/workers/scripts-search")) {
      assert.equal(url.searchParams.get("per_page"), "100");
      assert.equal(url.searchParams.get("page"), "1");
      const id = url.searchParams.get("id");
      const selected = id === null
        ? [...state.workerGraphs.values()]
        : [state.workerGraphs.get(id)].filter(Boolean);
      const values = selected.map((worker) => {
        const workerTarget = target.cloudflare.workers.find((entry) =>
          entry.workerId === worker.id
        );
        return {
          id: worker.id,
          script_name: worker.name,
          created_on: workerTarget.createdOn,
          modified_on: workerTarget.modifiedOn,
          environment_is_default: true,
          environment_name: "production"
        };
      });
      return cf(values, {
        count: values.length,
        page: 1,
        per_page: 100,
        total_count: values.length,
        total_pages: values.length === 0 ? 0 : 1
      });
    }
    const workerGraph = pathname.match(/\/workers\/workers\/([^/]+)$/);
    if (method === "GET" && workerGraph) {
      const value = state.workerGraphs.get(decodeURIComponent(workerGraph[1]));
      return value === undefined ? cf(null, undefined, 404) : cf(value);
    }
    const workerSettings = pathname.match(/\/workers\/scripts\/([^/]+)\/settings$/);
    if (method === "GET" && workerSettings) {
      const name = decodeURIComponent(workerSettings[1]);
      if (!state.workers.has(name)) return cf(null, undefined, 404);
      return cf(structuredClone(state.workerVersionSettings.get(name)));
    }
    if (method === "GET" && pathname.endsWith("/workers/scripts")) {
      assert.equal(url.search, "", "Worker script list is a documented SinglePage endpoint");
      return cf([...state.workerScripts.values()].map((script) => structuredClone(script)));
    }
    const scriptSettings = pathname.match(/\/workers\/scripts\/([^/]+)\/script-settings$/);
    if (method === "GET" && scriptSettings) {
      assert.equal(url.search, "");
      const name = decodeURIComponent(scriptSettings[1]);
      const value = state.workerScriptSettings.get(name);
      return value === undefined ? cf(null, undefined, 404) : cf(structuredClone(value));
    }
    const scriptSecrets = pathname.match(/\/workers\/scripts\/([^/]+)\/secrets$/);
    if (method === "GET" && scriptSecrets) {
      assert.equal(url.search, "", "Worker secret list is a documented SinglePage endpoint");
      const name = decodeURIComponent(scriptSecrets[1]);
      const value = state.workerSecrets.get(name);
      return value === undefined ? cf(null, undefined, 404) : cf(structuredClone(value));
    }
    const versionDetail = pathname.match(
      /\/workers\/scripts\/([^/]+)\/versions\/([^/]+)$/
    );
    if (method === "GET" && versionDetail) {
      assert.equal(url.search, "");
      const name = decodeURIComponent(versionDetail[1]);
      const versionId = decodeURIComponent(versionDetail[2]);
      const value = state.workerVersions.get(name)?.find((version) => version.id === versionId);
      return value === undefined ? cf(null, undefined, 404) : cf(structuredClone(value));
    }
    const versionList = pathname.match(/\/workers\/scripts\/([^/]+)\/versions$/);
    if (method === "GET" && versionList) {
      assert.equal(url.searchParams.get("per_page"), "10");
      const name = decodeURIComponent(versionList[1]);
      const values = state.workerVersions.get(name);
      if (values === undefined) return cf(null, undefined, 404);
      const page = Number(url.searchParams.get("page"));
      const pageValues = values.slice((page - 1) * 10, page * 10).map((version) => ({
        id: version.id,
        number: version.number,
        metadata: structuredClone(version.metadata)
      }));
      return cf({ items: pageValues }, {
        count: pageValues.length,
        page,
        per_page: 10,
        total_count: values.length,
        total_pages: values.length === 0 ? 0 : Math.ceil(values.length / 10)
      });
    }
    const deployments = pathname.match(/\/workers\/scripts\/([^/]+)\/deployments$/);
    if (method === "GET" && deployments) {
      assert.equal(url.search, "");
      const name = decodeURIComponent(deployments[1]);
      const value = state.workerDeployments.get(name);
      return value === undefined ? cf(null, undefined, 404) : cf(structuredClone(value));
    }
    const references = pathname.match(/\/workers\/scripts\/([^/]+)\/references$/);
    if (method === "GET" && references) {
      const name = decodeURIComponent(references[1]);
      return cf({
        services: { incoming: [...state.externalWorkerReferences], pages_function: false },
        durable_objects: [{
          service: name,
          durable_object_namespace_name: "ScannerContainer"
        }],
        dispatch_outbounds: []
      });
    }
    if (method === "GET" && pathname.includes("/workers/tails/by-consumer/")) {
      return cf([...state.tailProducers]);
    }
    if (method === "GET" && pathname.endsWith("/schedules")) {
      return cf({ schedules: [...state.cronSchedules] });
    }
    if (method === "GET" && pathname.endsWith("/subdomain")) {
      return cf({ enabled: state.workersDevEnabled, previews_enabled: false });
    }
    const workerDelete = pathname.match(/\/workers\/scripts\/([^/]+)$/);
    if (method === "DELETE" && workerDelete) {
      assert.equal(url.searchParams.has("force"), false);
      const name = decodeURIComponent(workerDelete[1]);
      state.workers.delete(name);
      state.workerScripts.delete(name);
      state.workerVersionSettings.delete(name);
      state.workerScriptSettings.delete(name);
      state.workerSecrets.delete(name);
      state.workerVersions.delete(name);
      state.workerDeployments.delete(name);
      const workerTarget = target.cloudflare.workers.find((entry) => entry.scriptName === name);
      state.workerGraphs.delete(workerTarget.workerId);
      state.durableObjects.delete(workerTarget.durableObjectNamespaceId);
      return noContent();
    }

    if (method === "GET" && pathname.endsWith("/workers/domains")) {
      assert.equal(url.search, "", "Worker domains is a documented SinglePage endpoint");
      const values = [...state.domains.values()];
      if (compactComputePages) {
        return Response.json({
          success: true, errors: null, result: values,
          result_info: { page: 1, per_page: values.length, count: values.length, total_count: values.length }
        });
      }
      return cf(values, { total_count: values.length, total_pages: 1 });
    }
    const domainDelete = pathname.match(/\/workers\/domains\/([^/]+)$/);
    if (method === "DELETE" && domainDelete) {
      const id = decodeURIComponent(domainDelete[1]);
      const domain = state.domains.get(id);
      // A real provider 404s an unknown id. Returning success made a delete of
      // something the adapter never observed indistinguishable from a correct
      // one, so the suite could not detect out-of-manifest deletion at all.
      if (domain === undefined) return cf(null, undefined, 404);
      state.domains.delete(id);
      if (cascadeDns && domain !== undefined) {
        for (const [recordId, record] of state.dnsRecords) {
          if (record.name === domain.hostname) state.dnsRecords.delete(recordId);
        }
      }
      return cfNoResult();
    }
    if (method === "GET" && pathname.endsWith("/dns_records")) {
      const requestedName = url.searchParams.get("name");
      const allValues = [...state.dnsRecords.values()].filter((record) =>
        requestedName === null || record.name === requestedName
      );
      const perPage = Number(url.searchParams.get("per_page") ?? 100);
      const page = Number(url.searchParams.get("page") ?? 1);
      const values = allValues.slice((page - 1) * perPage, page * perPage);
      return cf(values, {
        count: values.length,
        page,
        per_page: perPage,
        total_count: allValues.length,
        total_pages: allValues.length === 0
          ? (compactComputePages ? 1 : 0)
          : Math.ceil(allValues.length / perPage)
      });
    }
    const dnsRecordRoute = pathname.match(/\/dns_records\/([^/]+)$/);
    if (method === "GET" && dnsRecordRoute) {
      const id = decodeURIComponent(dnsRecordRoute[1]);
      const value = state.dnsRecords.get(id);
      return value === undefined ? cf(null, undefined, 404) : cf(structuredClone(value));
    }
    if (method === "DELETE" && dnsRecordRoute) {
      const id = decodeURIComponent(dnsRecordRoute[1]);
      // 404 an id this fixture never held, like the sibling GET above and like
      // the domain, token, worker and container routes. A fixture that reports
      // success for a delete it never performed cannot catch the one thing
      // this suite exists to catch: a teardown reaching a resource that is not
      // in its manifest.
      if (!state.dnsRecords.has(id)) return cf(null, undefined, 404);
      state.dnsRecords.delete(id);
      return cf({ id });
    }
    if (method === "GET" && pathname.endsWith("/certificate_packs")) {
      const perPage = Number(url.searchParams.get("per_page") ?? "20");
      const page = Number(url.searchParams.get("page") ?? "1");
      const values = [...state.certificates.values()];
      const pageValues = values.slice((page - 1) * perPage, page * perPage);
      return cf(structuredClone(pageValues), {
        count: pageValues.length,
        page,
        per_page: perPage,
        total_count: values.length,
        total_pages: values.length === 0 ? 0 : Math.ceil(values.length / perPage)
      });
    }
    const certificateRoute = pathname.match(/\/certificate_packs\/([^/]+)$/);
    if (certificateRoute) {
      const id = decodeURIComponent(certificateRoute[1]);
      const certificate = state.certificates.get(id);
      if (method === "DELETE") {
        assert.ok(certificate, `unknown certificate pack delete ${id}`);
        certificate.status = "pending_deletion";
        return cf({ id });
      }
      if (certificate === undefined) return cf(null, undefined, 404);
      if (certificate.status === "pending_deletion" && certificate.pollsRemaining > 0) {
        certificate.pollsRemaining -= 1;
      } else if (certificate.status === "pending_deletion") {
        certificate.status = "deleted";
      }
      const { pollsRemaining: _pollsRemaining, ...result } = certificate;
      return cf(result);
    }

    if (method === "GET" && pathname.endsWith("/containers/dash/applications")) {
      if (compactComputePages) {
        assert.equal(url.search, "?per_page=100");
        return cf([...state.containers.values()], { per_page: 100 });
      }
      const pageToken = url.searchParams.get("page_token");
      if (pageToken === null) {
        return cf(
          Array.from({ length: 100 }, (_, index) => ({ id: `unrelated-${index}`, name: `unrelated-${index}` })),
          { next_page_token: "second-page" }
        );
      }
      assert.equal(pageToken, "second-page");
      return cf([...state.containers.values()], { next_page_token: null });
    }
    const containerInstances = pathname.match(
      /\/containers\/dash\/applications\/([^/]+)\/instances$/
    );
    if (method === "GET" && containerInstances) {
      assert.equal(url.searchParams.get("per_page"), "100");
      const applicationId = decodeURIComponent(containerInstances[1]);
      const instanceState = state.containerInstances.get(applicationId);
      assert.ok(instanceState, "container instances require a present exact application");
      if (compactComputePages) {
        assert.equal(url.search, "?per_page=100");
        return cf({
          instances: instanceState.instances,
          durable_objects: instanceState.durableObjects
        }, { per_page: 100 });
      }
      const pageToken = url.searchParams.get("page_token");
      const offset = pageToken === null ? 0 : Number(pageToken.slice("instances-".length));
      if (pageToken !== null) assert.equal(pageToken, `instances-${offset}`);
      const durableObjects = instanceState.durableObjects.slice(offset, offset + 100);
      const nextOffset = offset + durableObjects.length;
      const generatedNextPageToken = nextOffset < instanceState.durableObjects.length
        ? `instances-${nextOffset}`
        : null;
      return cf({
        instances: structuredClone(instanceState.instances.slice(offset, offset + 100)),
        durable_objects: structuredClone(durableObjects)
      }, {
        next_page_token: state.containerInstanceNextTokenOverride ?? generatedNextPageToken
      });
    }
    const containerDeployments = pathname.match(
      /\/containers\/applications\/([^/]+)\/deployments$/
    );
    if (method === "GET" && containerDeployments) {
      assert.equal(url.search, "", "container deployment inventory is a bounded SinglePage endpoint");
      const applicationId = decodeURIComponent(containerDeployments[1]);
      const deployments = state.containerDeployments.get(applicationId);
      assert.ok(deployments, "container deployments require a present exact application");
      return cf(structuredClone(deployments));
    }
    const containerRollouts = pathname.match(
      /\/containers\/applications\/([^/]+)\/rollouts$/
    );
    if (method === "GET" && containerRollouts) {
      assert.equal(url.searchParams.get("limit"), "100");
      const applicationId = decodeURIComponent(containerRollouts[1]);
      const rollouts = state.containerRollouts.get(applicationId);
      assert.ok(rollouts, "container rollouts require a present exact application");
      const last = url.searchParams.get("last");
      const offset = last === null
        ? 0
        : rollouts.findIndex((entry) => entry.id === last) + 1;
      return cf(structuredClone(rollouts.slice(offset, offset + 100)));
    }
    const containerDelete = pathname.match(/\/containers\/applications\/([^/]+)$/);
    if (method === "DELETE" && containerDelete) {
      const applicationId = decodeURIComponent(containerDelete[1]);
      if (!state.containers.has(applicationId)) return cf(null, undefined, 404);
      state.containers.delete(applicationId);
      state.containerDeployments.delete(applicationId);
      state.containerRollouts.delete(applicationId);
      state.containerInstances.delete(applicationId);
      return cf({});
    }
    const containerGet = pathname.match(/\/containers\/applications\/([^/]+)$/);
    if (method === "GET" && containerGet) {
      const application = state.containers.get(decodeURIComponent(containerGet[1]));
      return application === undefined ? cf(null, undefined, 404) : cf(application);
    }

    if (method === "GET" && pathname.endsWith("/r2-catalog")) {
      const warehouses = [...state.buckets.values()].flatMap((bucket) =>
        bucket.catalog === false
          ? []
          : [{
              id: `${bucket.name}-catalog-id`,
              bucket: bucket.name,
              name: `${ACCOUNT}_${bucket.name}`,
              status: "active"
            }]
      );
      return cf({ warehouses });
    }
    const eventNotificationGet = pathname.match(
      /\/event_notifications\/r2\/([^/]+)\/configuration$/
    );
    if (method === "GET" && eventNotificationGet) {
      const bucket = state.buckets.get(decodeURIComponent(eventNotificationGet[1]));
      assert.ok(bucket, "event notification inventory requires a present bucket");
      if (bucket.eventQueues === null) {
        return cfError(11015, "workers.api.error.no_configs_found_for_bucket");
      }
      return cf({ bucketName: bucket.name, queues: bucket.eventQueues });
    }
    const bucketConfigurationGet = pathname.match(
      /\/r2\/buckets\/([^/]+)\/(lifecycle|cors|lock|sippy|domains\/custom|domains\/managed)$/
    );
    if (method === "GET" && bucketConfigurationGet) {
      const bucket = state.buckets.get(decodeURIComponent(bucketConfigurationGet[1]));
      assert.ok(bucket, "configuration inventory requires a present bucket");
      switch (bucketConfigurationGet[2]) {
        case "lifecycle": return cf({ rules: bucket.lifecycleRules });
        case "cors": return cf({ rules: bucket.corsRules });
        case "lock": return cf({ rules: bucket.lockRules });
        case "sippy": return bucket.sippy === null
          ? cfError(10007, "No Sippy configuration found")
          : cf(bucket.sippy);
        case "domains/custom": return cf({ domains: bucket.customDomains });
        case "domains/managed": return cf(bucket.managedDomain);
        default: throw new Error("unreachable bucket configuration fixture");
      }
    }

    const objectPrefix = "/objects/";
    const objectIndex = pathname.indexOf(objectPrefix);
    if (method === "DELETE" && objectIndex !== -1) {
      const bucketMatch = pathname.match(/\/r2\/buckets\/([^/]+)\/objects\//);
      const bucket = state.buckets.get(decodeURIComponent(bucketMatch[1]));
      const encoded = pathname.slice(objectIndex + objectPrefix.length);
      const key = encoded.split("/").map((segment) => decodeURIComponent(segment)).join("/");
      assert.equal(bucket.objects.delete(key), true, `unknown R2 object delete ${key}`);
      return cf({ key });
    }
    const objectList = pathname.match(/\/r2\/buckets\/([^/]+)\/objects$/);
    if (method === "GET" && objectList) {
      const bucket = state.buckets.get(decodeURIComponent(objectList[1]));
      const objects = [...bucket.objects.values()]
        .sort((left, right) => compareStagingTeardownCodeUnits(left.key, right.key));
      const cursor = url.searchParams.get("cursor");
      if (cursor === null && objects.length > 1) {
        return cf([objects[0]], { is_truncated: true, cursor: `cursor-${bucket.name}` });
      }
      if (cursor !== null) assert.equal(cursor, `cursor-${bucket.name}`);
      return cf(objects.slice(cursor === null ? 0 : 1), {
        is_truncated: false
      });
    }
    if (method === "GET" && pathname.endsWith("/r2/buckets")) {
      assert.equal(url.searchParams.get("per_page"), "1000");
      const buckets = [...state.buckets.values()].map((bucket) => ({
        creation_date: bucket.creation_date,
        jurisdiction: bucket.jurisdiction,
        location: bucket.location,
        name: bucket.name,
        storage_class: bucket.storage_class
      }));
      return cf({ buckets }, { cursor: null, per_page: 1000 });
    }
    const bucketRoute = pathname.match(/\/r2\/buckets\/([^/]+)$/);
    if (bucketRoute) {
      const bucketName = decodeURIComponent(bucketRoute[1]);
      if (method === "DELETE") {
        const bucket = state.buckets.get(bucketName);
        assert.equal(bucket.objects.size, 0);
        state.buckets.delete(bucketName);
        return cf({});
      }
      const bucket = state.buckets.get(bucketName);
      return bucket === undefined ? cfError(10006, "The specified bucket does not exist.") : cf({
        name: bucket.name,
        creation_date: bucket.creation_date,
        jurisdiction: bucket.jurisdiction,
        location: bucket.location,
        storage_class: bucket.storage_class
      });
    }

    if (method === "GET" && pathname.endsWith("/tokens/permission_groups")) {
      assert.equal(url.search, "");
      return cf(structuredClone(state.permissionGroups));
    }
    if (method === "GET" && pathname.endsWith("/tokens")) {
      assert.equal(url.searchParams.get("per_page"), "50");
      assert.equal(
        url.searchParams.get("include_expired"),
        "true",
        "complete account-token inventories must retain recently expired resources"
      );
      const page = Number(url.searchParams.get("page"));
      const values = [
        state.r2OperatorToken,
        ...state.credentials.values(),
        ...state.additionalAccountTokens
      ];
      const pageValues = values.slice((page - 1) * 50, page * 50);
      return cf(structuredClone(pageValues), {
        count: pageValues.length,
        page,
        per_page: 50,
        total_count: values.length
      });
    }
    const tokenRoute = pathname.match(/\/tokens\/([^/]+)$/);
    if (tokenRoute) {
      const id = decodeURIComponent(tokenRoute[1]);
      if (method === "DELETE") {
        if (!state.credentials.has(id)) return cf(null, undefined, 404);
        state.credentials.delete(id);
        return cf({ id });
      }
      const value = state.credentials.get(id);
      return value === undefined ? cf(null, undefined, 404) : cf(value);
    }

    throw new Error(`unexpected fixture provider request ${method} ${url.href}`);
  }

  return { state, calls, fetch, captureFetch: (input, init) => fetch(input, init, true) };
}

test("a short DNS or account page without stable totals cannot establish absence", async () => {
  for (const kind of ["dns", "credentialSets", "buckets"]) {
    for (const fault of ["missing", "no total", "duplicate", "unnamed"]) {
      const target = targetManifest();
      const provider = fixtureProvider(target);
      const adapter = cloudflareFixtureAdapter(target, {
        fetch: async (input, init) => {
          const response = await provider.fetch(input, init);
          const path = new URL(input).pathname;
          if (!path.endsWith(kind === "dns" ? "/dns_records" : "/tokens")) return response;
          const body = await fixtureResponseJson(response);
          if (fault === "missing") delete body.result_info;
          if (fault === "no total") delete body.result_info.total_count;
          if (fault === "duplicate") body.result[1].id = body.result[0].id;
          if (fault === "unnamed") delete body.result[0].name;
          return Response.json(body);
        }
      });
      await assert.rejects(adapter.observe(target.cloudflare[kind][0].logicalName, { phase: "before" }),
        /result_info|total_count|repeated item identity|\.name/, `${kind}: ${fault}`);
      assert.ok(provider.calls.every(({ method }) => method === "GET"));
    }
  }
});

test("an unrecognized wildcard cannot prove a staging bucket free of other writers", async () => {
  const account = "com.cloudflare.api.account";
  const bucket = "com.cloudflare.edge.r2.bucket";
  const prefix = `${bucket}.${ACCOUNT}_default_*`;
  for (const resources of [
    { [`${bucket}.*`]: "*" },
    { [`${account}.*`]: "*" },
    { [prefix]: "*" },
    { [`${account}.${ACCOUNT}`]: { [prefix]: "*" } },
    { [`${account}.*`]: { [`${bucket}.*`]: "*" } }
  ]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    provider.state.additionalAccountTokens.push({
      id: "e".repeat(32), name: "other", status: "active",
      policies: [{ effect: "allow", permission_groups: [{ id: R2_STORAGE_WRITE_PERMISSION_GROUP_ID }], resources }]
    });
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(adapter.observe(target.cloudflare.buckets[0].logicalName, { phase: "before" }),
      /unsupported wildcard/);
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("watch ingress cannot take credit for a missing component before its first deletion", async () => {
  for (const missing of ["domain", "record", "pack", "all"]) {
    const target = targetManifest();
    const watch = target.cloudflare.dns[1];
    const provider = fixtureProvider(target);
    const adapter = cloudflareFixtureAdapter(target, provider);
    const before = await adapter.observe(watch.logicalName, { phase: "before" });
    if (missing === "domain" || missing === "all") provider.state.domains.delete(watch.workerDomainId);
    if (missing === "record" || missing === "all") provider.state.dnsRecords.delete(watch.dnsRecords[0].id);
    if (missing === "pack" || missing === "all") provider.state.certificates.delete(watch.certificatePackId);
    await assert.rejects(adapter.remove(watch.logicalName, before.externalIds), /ingress changed/);
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("only an observed domain detach can account for a newly retiring watch pack", async () => {
  for (const status of ["pending_deletion", "deleted", "missing", "wrong-host"]) {
    const target = targetManifest();
    const watch = target.cloudflare.dns[1];
    const provider = fixtureProvider(target, { cascadeDns: true, certificatePollsBeforeDeleted: 1 });
    const adapter = cloudflareFixtureAdapter(target, {
      fetch: async (input, init) => {
        const response = await provider.fetch(input, init);
        if (init.method === "DELETE" && new URL(input).pathname.endsWith("/domains/" + watch.workerDomainId)) {
          const pack = provider.state.certificates.get(watch.certificatePackId);
          if (status === "missing") provider.state.certificates.delete(watch.certificatePackId);
          else if (status === "wrong-host") {
            pack.status = "deleted";
            pack.hosts = ["another.example.test"];
          } else pack.status = status;
        }
        return response;
      }
    });
    const before = await adapter.observe(watch.logicalName, { phase: "before" });
    const removal = adapter.remove(watch.logicalName, before.externalIds);
    if (status === "wrong-host") await assert.rejects(removal, /hosts|hostname/);
    else {
      await removal;
      assert.equal((await adapter.observe(watch.logicalName, { phase: "after" })).state, "absent");
    }
    assert.equal(provider.calls.filter(({ method }) => method === "DELETE").length, 1);
  }
});

test("slow certificate and container removals can converge on read six without a second delete", async () => {
  for (const kind of ["certificate", "container"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target, { certificatePollsBeforeDeleted: 5 });
    const item = kind === "certificate" ? target.cloudflare.dns[1] : target.cloudflare.containers[0];
    const delays = [];
    let lag = 0;
    let writes = 0;
    const adapter = createCloudflareStagingTeardownAdapter({
      manifest: target, credentials: exactCredentials(), sessionId: SESSION_ID,
      persistRaw: async () => undefined,
      apiBaseUrl: "https://api.cloudflare.test",
      sleepImpl: async (delay) => { delays.push(delay); },
      fetchImpl: async (input, init) => {
        const response = await provider.fetch(input, init);
        if (init.method === "DELETE" && new URL(input).pathname.endsWith("/" +
            (kind === "certificate" ? item.certificatePackId : item.applicationId))) writes++;
        if (kind === "container" && writes && init.method === "GET" &&
            new URL(input).pathname.endsWith("/" + item.applicationId) && lag++ < 5) {
          return Response.json({ success: true, errors: [], result: { id: item.applicationId, name: item.applicationName } });
        }
        return response;
      }
    });
    const before = await adapter.observe(item.logicalName, { phase: "before" });
    await adapter.remove(item.logicalName, before.externalIds);
    assert.deepEqual(delays, [1_000, 3_000, 7_000, 15_000, 24_000]);
    assert.equal(writes, 1);
    assert.equal((await adapter.observe(item.logicalName, { phase: "after" })).state, "absent");
  }
});

async function rehearseFinalReads(target, intercept, compactComputePages = true) {
  const provider = fixtureProvider(target, { compactComputePages });
  const saved = new Set();
  const reads = [];
  const writes = [];
  let final = false;
  const composite = createCompositeStagingTeardownProviderAdapter({
    targetManifest: target,
    trustedCommit: COMMIT,
    trustedCloudflareAccountId: ACCOUNT,
    trustedCloudflareZoneId: ZONE,
    credentials: exactCredentials(),
    sessionId: SESSION_ID,
    sleepImpl: async () => undefined,
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      if (final) {
        assert.equal(init.method, "GET");
        reads.push(url.href);
        const replacement = intercept?.(reads.length, url);
        if (replacement) return replacement;
      } else if (init.method !== "GET") writes.push(url.href);
      return provider.fetch(input, init);
    },
    persistRaw: async (name) => {
      assert.equal(saved.has(name), false, name);
      saved.add(name);
    },
    cloudflareApiBaseUrl: "https://api.cloudflare.test",
    githubApiBaseUrl: "https://api.github.test"
  });
  const transcript = await runStagingTeardown({
    adapter: {
      ...composite,
      async observe(logicalName, context) {
        if (context.phase === "after") final = true;
        return composite.observe(logicalName, context);
      }
    },
    resources: STAGING_RESOURCE_CONTRACT,
    session: { id: SESSION_ID },
    stagingSourceCommit: COMMIT,
    now: () => new Date("2026-08-01T12:00:00.000Z")
  });
  assert.ok(transcript.inventory.after.every((entry) => entry.state === "absent"));
  return { reads, writes, transcript };
}

test("a single 503 at each final GET repeats exactly that read and preserves the same evidence", async () => {
  for (const [makeTarget, compact, count] of [
    [targetManifest, true, 21], [scannerOnlyTarget, true, 19],
    [targetManifest, false, 23], [scannerOnlyTarget, false, 21]
  ]) {
    const baseline = await rehearseFinalReads(makeTarget(), undefined, compact);
    assert.equal(baseline.reads.length, count);
    for (const [index, url] of baseline.reads.entries()) {
      const result = await rehearseFinalReads(makeTarget(), (count) =>
        count === index + 1 ? Response.json({}, { status: 503 }) : null, compact);
      const expected = [...baseline.reads];
      expected.splice(index, 0, url);
      assert.deepEqual(result.reads, expected);
      assert.deepEqual(result.writes, baseline.writes);
      assert.deepEqual(result.transcript, baseline.transcript);
    }
  }
});

test("final inventory requires a complete fresh list, bounded retries and valid responses", async () => {
  const target = targetManifest();
  const application = target.cloudflare.containers[0];
  const listed = { id: application.applicationId, name: application.applicationName };
  for (const stale of [1, 3]) {
    let emitted = 0;
    const result = rehearseFinalReads(target, (_count, url) => {
      if (url.pathname.endsWith("/containers/dash/applications") && emitted++ < stale) {
        return Response.json({ success: true, errors: [], result: [listed], result_info: { per_page: 100 } });
      }
    });
    if (stale === 1) await result;
    else await assert.rejects(result, /container still listed/);
  }
  for (const status of [403, 503]) {
    let calls = 0;
    await assert.rejects(rehearseFinalReads(target, () => {
      calls++;
      return Response.json({}, { status });
    }), new RegExp(`HTTP ${status}`));
    assert.equal(calls, status === 503 ? 3 : 1);
  }
  let transient = 0;
  await assert.rejects(rehearseFinalReads(target, (count) => {
    if (count % 2 === 0) return;
    transient++;
    return Response.json({}, { status: 503 });
  }), /HTTP 503|retry limit/);
  assert.equal(transient, 17);
});

test("both capture and the removal preflight require the deployed build binding", async () => {
  for (const fault of ["missing", "duplicate", "stale", "secret"]) {
    const target = targetManifest();
    const provider = fixtureProvider(target);
    const worker = target.cloudflare.workers[0];
    const bindings = provider.state.workerVersionSettings.get(worker.scriptName).bindings;
    const build = bindings.find(({ name }) => name === "SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT");
    assert.equal(build.text, COMMIT);
    if (fault === "missing") bindings.splice(bindings.indexOf(build), 1);
    if (fault === "duplicate") bindings.push({ ...build });
    if (fault === "stale") build.text = "b".repeat(40);
    if (fault === "secret") {
      build.type = "secret_text";
      delete build.text;
    }
    const error = /unique bounded binding|exact staging source commit/;
    await assert.rejects(captureFixtureTarget(target, provider), error);
    const adapter = cloudflareFixtureAdapter(target, provider);
    await assert.rejects(adapter.observe(worker.logicalName, { phase: "before" }), error);
    assert.ok(provider.calls.every(({ method }) => method === "GET"));
  }
});

test("sizing a scanner-only staging inventory accounts for both objects per report", () => {
  const target = scannerOnlyTarget();
  const bucket = target.cloudflare.buckets[0];
  bucket.objects = [];
  for (let reports = 1; reports <= 71; reports++) {
    const id = "20261225-" + String(reports).padStart(32, "0");
    for (const prefix of ["v3/reports/", "v3/retention/expiring/"]) {
      bucket.objects.push({
        ...stagingObject(prefix + id + ".json", reports),
        etag: "a".repeat(32),
        size: prefix === "v3/reports/" ? 1500000 : 200,
        httpMetadata: { contentType: "application/json; charset=utf-8" }
      });
    }
    if (![30, 70, 71].includes(reports)) continue;
    bucket.objects.sort((a, b) => a.key < b.key ? -1 : 1);
    if (reports === 71) {
      assert.throws(() => validateStagingTeardownTargetManifest(target, COMMIT), StagingTeardownSizeError);
    } else {
      validateStagingTeardownTargetManifest(target, COMMIT);
    }
  }
});

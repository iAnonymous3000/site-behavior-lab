/**
 * The development-exclusion set for calibration candidate universes
 * (scripts/calibration-candidate-universe-build.mjs applies it;
 * scripts/calibration-candidate-universe-lib.mjs only ever REMOVES with it).
 *
 * A confirmatory frame must not contain a site this project's development
 * already visited: the censoring analysis's boundary requires development
 * sites to be excluded or the frame fixed from an independent universe. The
 * derivation therefore reads every repository surface that RECORDS a visit
 * by this project's scanner or its studies, and nothing else ranks, admits,
 * or orders a candidate.
 *
 * WHAT "DEVELOPMENT-VISITED" MEANS (owner ruling, 2026-10-03): a site the
 * scanner opened as the page under test, requested or landed on. A host a
 * scan recorded only as a third party inside another subject's report (a
 * request, frame, cookie or tracker host), or a domain named only in code or
 * prose, was never opened as the page under test and is not excluded. So
 * reports contribute their subject fields only (reportSubjectValues), and
 * outbrain.com, bbc.co.uk, foxbusiness.com, ap.org, philly.com,
 * cbslocal.com, inquirer.com and cbsnews.com stay in the 2026-10 universe.
 *
 * Three rules, each learned from a way the earlier derivation leaked:
 *
 * 1. CLOSED SURFACE LIST, FAIL CLOSED. Every surface below must exist and
 *    must parse; every report and every catalog entry must name at least one
 *    domain. The earlier builder skipped a missing path in silence (it read
 *    a config/ directory that never existed and never read the featured
 *    catalog, the corpus seed, or the screening rows) and swallowed an
 *    unreadable report as "nothing to exclude", so a surface could vanish
 *    and the build still succeeded. A wrong exclusion costs one source slot;
 *    a missed one contaminates the frame.
 * 2. REGISTRABLE DOMAINS. Candidates are registrable domains, matched
 *    exactly, so a visit recorded as en.wikipedia.org or
 *    {label}.clevelandclinic.org (a redacted public label) excluded nothing.
 *    Each recorded host contributes its www-stripped form (as before) plus
 *    its registrable domain with and without the PSL private section, via
 *    the same tldts the scanner's registrableDomain uses. Leading redaction
 *    placeholders are dropped first.
 * 3. Rebuilding a study must never exclude its own pilot. A different
 *    study's labeled pilot is prior exposure, even when sizing failed.
 *
 * NOT_DEVELOPMENT_VISIT_RECORDS classifies every other entry under the
 * scoped roots with the reason it is not read; the test suite requires that
 * every entry there is either a surface or classified, so a new collection
 * cannot land unread without someone deciding.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { getDomain } from "tldts";
import { V1_BINDING_PATH } from "./v1-release-contract.mjs";

const HOST_GRAMMAR = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const REDACTION_PLACEHOLDER = /^\{[a-z-]+\}$/;

function fail(message) {
  throw new Error(`development exclusions: ${message}`);
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every domain one recorded value names: the www-stripped host and its
 * registrable domain (PSL private section included, as the scanner computes
 * it, and ICANN-only, which is the broader of the two). A value that is not
 * a host or URL names nothing.
 */
export function developmentDomainsOf(value) {
  if (typeof value !== "string" || value.length === 0) return [];
  let host = value.trim().toLowerCase();
  const scheme = host.indexOf("://");
  if (scheme !== -1) host = host.slice(scheme + 3);
  host = host.split(/[/?#]/, 1)[0];
  if (host.includes("@")) host = host.slice(host.lastIndexOf("@") + 1);
  host = host.replace(/:\d+$/, "").replace(/\.$/, "");
  const labels = host.split(".");
  while (labels.length > 0 && REDACTION_PLACEHOLDER.test(labels[0])) labels.shift();
  host = labels.join(".");
  if (!HOST_GRAMMAR.test(host)) return [];
  const names = new Set([host.replace(/^www\./, "")]);
  for (const options of [{ allowPrivateDomains: true }, {}]) {
    const registrable = getDomain(host, options);
    if (typeof registrable === "string" && registrable.length > 0) names.add(registrable);
  }
  return [...names];
}

function readJson(rootDir, relativePath) {
  const file = path.join(rootDir, relativePath);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    fail(`${relativePath} cannot be read (${error.code ?? error.message})`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`${relativePath} is not JSON (${error.message})`);
  }
}

function arrayAt(value, key, where) {
  const array = key === null ? value : isRecord(value) ? value[key] : undefined;
  if (!Array.isArray(array) || array.length === 0) {
    fail(`${where} has no ${key === null ? "entries" : `"${key}" entries`}; the surface changed shape`);
  }
  return array;
}

/**
 * The fields a committed report names its subject by, across v1, v2 and v3.
 * A v3 report names the requested URL, the URL it landed on, its canonical
 * domain, and the URL each arm landed on; its network rows and its policy
 * page are what the subject loaded, not the page under test.
 */
function reportSubjectValues(report) {
  const values = [];
  for (const side of [report, report?.run, report?.baseline, report?.variant]) {
    if (!isRecord(side)) continue;
    values.push(
      side.requestedUrl,
      side.summary?.firstPartyDomain,
      side.conditions?.requestedUrl,
      side.conditions?.finalUrl,
      side.subject?.requested?.origin,
      side.subject?.requested?.registrableDomain,
      side.subject?.observed?.origin,
      side.subject?.observed?.registrableDomain
    );
  }
  if (isRecord(report)) {
    values.push(report.targetUrl, report.finalUrl, report.canonicalDomain);
    for (const arm of [report.leadArm, ...(Array.isArray(report.comparisonArms) ? report.comparisonArms : [])]) {
      if (isRecord(arm)) values.push(arm.finalUrl);
    }
  }
  return values;
}

function reportDirectory(relativePath, { indexFile = null } = {}) {
  return {
    path: relativePath,
    kind: "report-directory",
    items(rootDir) {
      const dir = path.join(rootDir, relativePath);
      if (!statSync(dir).isDirectory()) fail(`${relativePath} is not a directory`);
      const items = [];
      for (const name of readdirSync(dir).sort()) {
        // A provenance sidecar carries ids and digests, never a subject; the
        // keep file only holds the directory open.
        if (name.endsWith(".provenance.json") || name === ".gitkeep") continue;
        // The index is its own declared surface, read by its own fields.
        if (name === indexFile) continue;
        if (!name.endsWith(".json")) fail(`${relativePath}/${name} is not a report; classify it`);
        const where = `${relativePath}/${name}`;
        items.push({ where, values: reportSubjectValues(readJson(rootDir, where)) });
      }
      if (items.length === 0) fail(`${relativePath} holds no reports`);
      return items;
    }
  };
}

// A published journey has one top-level subject shared across all visits.
// Destinations in its reduced rows can be embedded services, not study sites.
function journeyStudy(relativePath) {
  return {
    path: relativePath,
    kind: "json-entries",
    items(rootDir) {
      const record = readJson(rootDir, relativePath);
      if (record?.schema !== "sbl-journey/1" || typeof record.site !== "string" || !HOST_GRAMMAR.test(record.site)) {
        fail(`${relativePath} has no valid journey subject`);
      }
      for (const profile of arrayAt(record, "profiles", relativePath)) arrayAt(profile, "visits", relativePath);
      return [{ where: relativePath, values: [record.site] }];
    }
  };
}

function jsonEntries(relativePath, key, fields) {
  return {
    path: relativePath,
    kind: "json-entries",
    items(rootDir) {
      const entries = arrayAt(readJson(rootDir, relativePath), key, relativePath);
      return entries.map((entry, index) => ({
        where: `${relativePath} ${key ?? ""}[${index}]`,
        values: typeof entry === "string" ? [entry] : fields.map((field) => entry?.[field])
      }));
    }
  };
}

const STATIC_V3_FIXTURE = "scripts/fixtures/smoke-v3-example.json";
const READER_STUDY = "public/verification/reader-actions-2026-12-29.json";

/**
 * Every repository surface that records a visit by this project's scanner or
 * studies. Paths are exact: each must exist, and the test suite pins that.
 */
export const DEVELOPMENT_EXCLUSION_SURFACES = Object.freeze([
  // The published corpus, every report shape (v1 single and comparison, v2
  // single and comparison). The earlier reader knew only the v1 fields.
  reportDirectory("public/reports", { indexFile: "index.json" }),
  // The corpus index: one row per published report, by domain and URL.
  jsonEntries("public/reports/index.json", "reports", ["domain", "requestedUrl"]),
  // The v3 seed corpus (scripts/seed-v3-corpus.mjs): every report is a real
  // visit by the v3 scanner. Each refresh replaces the files, whose names
  // carry the scan date, so the directory is the surface.
  reportDirectory("public/v3/reports"),
  // These development visits remain excluded after the public examples rotate.
  jsonEntries("research/v3-fieldwork/examples-2026-12-17.json", "sites", ["domain"]),
  journeyStudy("docs/experiments/reference/mozilla.json"),
  journeyStudy("docs/experiments/reference/mozilla-notices.json"),
  journeyStudy("docs/experiments/reference/mozilla-withdrawal.json"),
  // All three parts of this study used the same live site. Count the
  // subject even if a particular step yielded no additional requests.
  {
    path: READER_STUDY,
    kind: "json-entries",
    items(rootDir) {
      const record = readJson(rootDir, READER_STUDY);
      if (record?.schema !== "sbl-reading-summary/1" ||
          typeof record.domain !== "string" || !HOST_GRAMMAR.test(record.domain)) {
        fail(`${READER_STUDY} has no valid reading study subject`);
      }
      for (const part of ["pilot", "confirmation", "input"]) {
        arrayAt(record[part], "rows", `${READER_STUDY} ${part}`);
      }
      return [{ where: READER_STUDY, values: [record.domain] }];
    }
  },
  // Real scanner reports kept as test fixtures (two are no longer published).
  reportDirectory("test-fixtures/reports"),
  reportDirectory("test-fixtures/v3"),
  // The static test keeps a real report and its index row even after
  // the public sample rotates. Each must still name its own subject.
  {
    path: STATIC_V3_FIXTURE,
    kind: "json-entries",
    items(rootDir) {
      const sample = readJson(rootDir, STATIC_V3_FIXTURE);
      return ["row", "report"].map(key => ({
        where: `${STATIC_V3_FIXTURE} ${key}`,
        values: reportSubjectValues(sample?.[key])
      }));
    }
  },
  // The featured gallery catalog, including entries deferred by
  // scanAvailability: a deferral means the scanner visited and was refused.
  jsonEntries("public/featured-sites.json", "sites", ["domain", "url"]),
  // The corpus de-bias seed catalog.
  jsonEntries("public/corpus-seed-sites.json", "sites", ["domain", "url"]),
  // The scanner-fidelity frame.
  jsonEntries("public/scanner-fidelity-sites.json", "sites", ["url"]),
  // The featured readjudication receipt: per-domain scan outcomes, kept even
  // after a domain leaves the catalog.
  {
    path: "research/ops-receipts/featured-readjudication.json",
    kind: "json-entries",
    items(rootDir) {
      const where = "research/ops-receipts/featured-readjudication.json";
      const receipt = readJson(rootDir, where);
      const items = [];
      for (const [cycleIndex, cycle] of arrayAt(receipt, "cycles", where).entries()) {
        for (const [index, outcome] of arrayAt(cycle, "outcomes", `${where} cycles[${cycleIndex}]`).entries()) {
          items.push({ where: `${where} cycles[${cycleIndex}].outcomes[${index}]`, values: [outcome?.domain] });
        }
      }
      for (const [index, disposition] of arrayAt(receipt, "dispositions", where).entries()) {
        items.push({ where: `${where} dispositions[${index}]`, values: [disposition?.domain] });
      }
      return items;
    }
  },
  // Repeatability study 1: the frame and the rows actually visited.
  jsonEntries("research/repeatability/urls.json", null, []),
  jsonEntries("research/repeatability/results.json", "rows", ["url"]),
  // The 2026-08-13 pixel-events screening: both candidate lists and both
  // result sets (rows record the visit; candidates the intended frame).
  jsonEntries("research/pixel-events-screening-2026-08-13/candidates.json", null, ["url"]),
  jsonEntries("research/pixel-events-screening-2026-08-13/results.json", "rows", ["url"]),
  jsonEntries("research/pixel-events-screening-2026-08-13/tcf-candidates.json", null, ["url"]),
  jsonEntries("research/pixel-events-screening-2026-08-13/tcf-results.json", "rows", ["url"]),
  // The 2026-07-28 pixel-events calibration pilot: its frame and scan rows.
  jsonEntries("calibration/pixel-events-pilot-2026-07-28/frame.json", "sites", ["url"]),
  jsonEntries("calibration/pixel-events-pilot-2026-07-28/scan-results.json", "results", ["url"]),
  // The monthly toolchain canary panel, scanned on staging every epoch.
  jsonEntries("scripts/fixtures/toolchain-canary-panel.json", "cases", ["domain", "url"]),
  // Every committed canary panel, one exact path per panel: a case that left
  // the current panel was still scanned on staging in the epochs before.
  jsonEntries("scripts/fixtures/toolchain-canary-panels/monthly-toolchain-canary-v1.json", "cases", ["domain", "url"]),
  jsonEntries("scripts/fixtures/toolchain-canary-panels/monthly-toolchain-canary-v2.json", "cases", ["domain", "url"]),
  // The candidates a qualifying capture scans on staging before a panel change.
  jsonEntries("scripts/fixtures/toolchain-canary-qualification-panel.json", "cases", ["domain", "url"]),
  // The real PageGraph capture kept as a parser fixture.
  {
    path: "lib/__fixtures__/pagegraph/real-wikipedia-2026-07-19.meta.json",
    kind: "json-entries",
    items(rootDir) {
      const where = "lib/__fixtures__/pagegraph/real-wikipedia-2026-07-19.meta.json";
      const meta = readJson(rootDir, where);
      return [{ where, values: [meta?.capture?.requestedUrl, meta?.capture?.finalUrl] }];
    }
  },
  // The production synthetic's fixed targets, scanned every hour.
  {
    path: "lib/production-synthetic.ts",
    kind: "typescript-literal",
    items(rootDir) {
      const where = "lib/production-synthetic.ts";
      let text;
      try {
        text = readFileSync(path.join(rootDir, where), "utf8");
      } catch (error) {
        fail(`${where} cannot be read (${error.code ?? error.message})`);
      }
      const block = /PRODUCTION_SYNTHETIC_TARGETS: readonly string\[\] = Object\.freeze\(\[([^\]]*)\]\)/.exec(text);
      if (block === null) fail(`${where} no longer declares PRODUCTION_SYNTHETIC_TARGETS as a frozen literal`);
      const targets = [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
      if (targets.length === 0) fail(`${where} declares no synthetic targets`);
      return targets.map((target, index) => ({ where: `${where} target[${index}]`, values: [target] }));
    }
  },
  // The GPC worker watch page, on this site's own origin. Its URL is born in
  // this module; nothing scans it until the synthetic's allowlist names it,
  // and reading it here keeps that page out of a frame from the start.
  {
    path: "lib/gpc-worker-watch-page.ts",
    kind: "typescript-literal",
    items(rootDir) {
      const where = "lib/gpc-worker-watch-page.ts";
      let text;
      try {
        text = readFileSync(path.join(rootDir, where), "utf8");
      } catch (error) {
        fail(`${where} cannot be read (${error.code ?? error.message})`);
      }
      const literal = /export const GPC_WORKER_WATCH_PAGE_URL = "([^"]+)";/.exec(text);
      if (literal === null) fail(`${where} no longer declares GPC_WORKER_WATCH_PAGE_URL as a string literal`);
      return [{ where: `${where} page`, values: [literal[1]] }];
    }
  }
]);

/**
 * Every other entry under the scoped roots, with the reason it is not read.
 * A key ending in "/" covers everything under that directory and a key
 * ending in "*" everything that starts with the rest. The scoped roots are
 * DEVELOPMENT_EXCLUSION_SCOPE; a test requires every entry there to be a
 * surface or listed here, and every key here to exist, but for the files
 * CLASSIFIED_WHEN_PRESENT names.
 */
export const DEVELOPMENT_EXCLUSION_SCOPE = Object.freeze([
  "public",
  "research",
  "calibration",
  "docs/experiments/reference",
  "test-fixtures",
  "scripts/fixtures",
  "lib/__fixtures__"
]);

export const NOT_DEVELOPMENT_VISIT_RECORDS = Object.freeze({
  "public/.well-known/": "this site's own security.txt",
  "public/_headers": "this site's own response headers",
  "public/verification/privacy-outcomes-2026-12-29.json": "offline browser outcomes on synthetic in-memory pages only",
  "public/verification/policy-direct-v10.json": "invented notice and closed loopback study only",
  "public/verification/policy-qualified-v10.json": "second synthetic notice on the same local fixture",
  "public/verification/policy-examples-v10.json": "texts and server counts for the two loopback policy examples only",
  "public/verification/policy-direct-v11.json": "invented notice and closed loopback study only",
  "public/verification/policy-qualified-v11.json": "second synthetic notice on the same local fixture",
  "public/verification/review-controls-v11.json": "texts and receiver counters from synthetic controls",
  "public/verification/parameter-shapes-v11.json": "five artificial inputs on a closed loopback fixture",
  "public/verification/receiver-2026-12-27-v11.json.gz": "scripted loopback exercises on reserved example origins only",
  "public/verification/receiver-2026-12-27-v11-extensions.json.gz": "scripted loopback exercises on reserved example origins only",
  "public/verification/receiver-2026-12-25.json.gz": "scripted loopback exercises on reserved example origins only",
  "public/verification/receiver-2026-12-26.json.gz": "scripted loopback exercises on reserved example origins only",
  "public/verification/receiver-2026-12-26-v9.json.gz": "scripted loopback exercises on reserved example origins only",
  "public/verification/receiver-2026-12-26-v9-extensions.json.gz": "scripted loopback exercises on reserved example origins only",
  "public/schemas/": "JSON schemas; example hosts only",
  "public/corpus-stats.json": "aggregates over public/reports, which is read",
  "public/corrections.json": "names report ids, never a domain",
  "public/corrections.schema.json": "schema",
  "public/fonts/": "this site's own type: font files and their licences",
  "public/metric-contract.v1.json": "metric definitions",
  "public/monitor/": "this site's own GPC worker watch page; its URL is read from lib/gpc-worker-watch-page.ts",
  "public/scan-report.schema.json": "schema",
  "public/service-role-taxonomy.v1.json": "third-party service roles, not visited sites",
  "public/transparency-log.json": "names report ids and digests, never a domain",
  "public/transparency-log.schema.json": "schema",
  "public/v3/corpus-snapshot.json": "aggregates and rows over public/v3/reports, which is read",
  "public/v3/manifest.json": "names each report in public/v3/reports, which is read",
  "research/calibration-censoring/": "analysis code and findings over public/reports, which is read",
  "research/measurement-candidate/": "policy and definition artifacts; no site list",
  "research/reader-actions/capture.mjs": "capture code only. The recorded subject is read from the published reader study",
  "research/privacy-outcomes/replay.mjs": "disposable profiles on reserved test origins with no live targets",
  "research/ops-evidence/": "operations notes; no site list",
  "research/production-deployments/": "signed records of this project's own scanner deployments; no site",
  "research/ops-receipts/r2-lifecycle-readback.json": "storage lifecycle receipt; no site",
  "research/ops-receipts/durable-replay/": "durable-job replay receipts; no site",
  "research/ops-receipts/release-tag-governance/": "release governance receipt; no site",
  "research/ops-receipts/waf-admission-probe-2026-07-31.txt": "probe of this project's own scan host only",
  "research/repeatability/PREREGISTRATION.md": "prose; its frame is urls.json, which is read",
  [V1_BINDING_PATH]: "the 1.0 carrier's binding of a commit, a tree and evidence digests; no site",
  "research/repeatability/RESULT.md": "prose over results.json, which is read",
  "research/repeatability-2/": "preregistration only; its sites file was never committed or collected",
  "research/shields-first-party-2026-10/PREREGISTRATION.md":
    "prose, not collected; every roster site is the subject of committed reports, which are read",
  // Do not classify the directory. A future plan, ledger or report needs its own review.
  "research/investigation-evaluation.md": "blinded evaluation protocol, loopback counts and a worked example from the public reports already read",
  "research/v3-fieldwork/PILOT.md": "proposed protocol without a target list, recorded visits or labels",
  "research/share-expiry-2026-12-27.json": "synthetic storage expiry and cleanup operations, no website visits or site identifiers",
  "research/v3-fieldwork/README.md": "prose over the public reports and fieldwork examples already read, plus loopback checks",
  "research/v3-fieldwork/acquire.ts": "single-visit CLI driver without a target list or recorded visits",
  "research/v3-fieldwork/attempt-ledger.ts": "offline validator without a target list or recorded visits",
  "research/v3-fieldwork/browser-comparison-2026-12-27.json": "loopback-only receiver and browser checks with no field sites",
  "research/v3-fieldwork/comparison-design-2026-12-27.json": "simulation counts over generated scenarios, no field inputs",
  "research/v3-fieldwork/comparison-design.ts": "offline algorithm simulation, no visits or field inputs",
  "research/v3-fieldwork/consent-rehearsal.ts": "offline scoring exercise with invented reports and labels on reserved example URLs",
  "research/v3-fieldwork/controlled-online-2026-12-25.json": "aggregate counters from scripted local investigation pages, no field sites",
  "research/v3-fieldwork/controlled-online-2026-12-26.json": "aggregate counters from scripted local investigation pages, no field sites",
  "research/v3-fieldwork/controlled-online-2026-12-27-v11.json": "aggregate counters from scripted local investigation pages, no field sites",
  "research/v3-fieldwork/controlled-online-2026-12-27-v11-extensions.json": "aggregate counters from scripted local investigation pages, no field sites",
  "research/v3-fieldwork/controlled-online-2026-12-26-v9.json": "aggregate counters from scripted local investigation pages, no field sites",
  "research/v3-fieldwork/controlled-online-2026-12-26-v9-extensions.json": "aggregate counters from scripted local investigation pages, no field sites",
  "research/v3-fieldwork/controlled-pairs-2026-12-25.json": "results from loopback visits and supplied DNS answers only, no field sites",
  "research/v3-fieldwork/controlled-pairs-2026-12-26.json": "results from loopback visits and supplied DNS answers only, no field sites",
  "research/v3-fieldwork/controlled-pairs.ts": "synthetic page generator and scoring for local visits without a field roster",
  "research/v3-fieldwork/coverage.ts": "analysis code over public/v3/reports, which is read",
  "research/v3-fieldwork/receiver-plan.ts": "synthetic documents and a fixed trial schedule for a loopback server",
  "research/v3-fieldwork/receiver-score.ts": "offline counter comparisons without any sites",
  "research/v3-fieldwork/loopback.ts": "local HTTP receiver and request matching helpers, no field sites",
  "research/v3-fieldwork/reference-trial-2026-12-27.json": "synthetic passage retrieval with generated references, no field sites or participants",
  "research/v3-fieldwork/model-rehearsal-2026-12-27.json": "answers and timings over invented configurations, no field sites or human participants",
  "research/v3-fieldwork/run.ts": "visit scheduler and loopback fixtures, no embedded field sites or observations",
  "research/v3-fieldwork/visit-order.ts": "schedule sensitivity analysis on generated profiles only",
  "research/v3-fieldwork/visit-order-2026-12-27.json": "enumerated probabilities and generated timing scenarios, no site identifiers",
  "research/v3-fieldwork/visit-order-plan.md": "protocol for an offline order comparison without website targets",
  "research/v3-fieldwork/tsconfig.json": "compiler settings for the fieldwork tools",
  "calibration/cname-uncloaking-*": "other labeled pilot sets are read dynamically, own and unlabelled inputs do not count",
  "calibration/pixel-events-pilot-2026-07-28/REPORT.md": "prose over frame.json, which is read",
  "calibration/pixel-events-pilot-2026-07-28/analysis.json": "rates; no site",
  "calibration/pixel-events-pilot-2026-07-28/assemble-study.mjs": "assembly code",
  "calibration/pixel-events-pilot-2026-07-28/labeling-workflow.js": "labeling code",
  "calibration/pixel-events-pilot-2026-07-28/labels.json": "labels keyed by frame.json case ids",
  "calibration/pixel-events-pilot-2026-07-28/packets/": "per-case evidence keyed by frame.json case ids",
  "calibration/pixel-events-pilot-2026-07-28/run-scans.mjs": "the code that scanned frame.json",
  "calibration/pixel-events-pilot-2026-07-28/study.json": "study keyed by frame.json case ids",
  "test-fixtures/admission-attempt-runtime.test.ts": "runtime test; synthetic hosts",
  "test-fixtures/consent-journey.json": "synthetic consent rehearsal on the loopback receiver only",
  "test-fixtures/container-continuity.test.ts": "local storage test with synthetic hosts and no outbound requests",
  "test-fixtures/durable-scan-job-runtime.test.ts": "runtime test; synthetic hosts",
  "test-fixtures/encrypted-watch-flag-runtime.test.ts": "runtime test; synthetic hosts",
  "test-fixtures/report-read-edge-runtime.test.ts": "runtime test; synthetic hosts",
  "test-fixtures/scan-admission-path-runtime.test.ts": "runtime test; synthetic hosts",
  "test-fixtures/miniflare.ts": "offline Worker test configuration with no recorded visits",
  "scripts/fixtures/smoke-online-complete.json": "synthetic online journey on the reserved example.org",
  "scripts/fixtures/smoke-single-report.json": "synthetic report of the reserved example.com",
  "lib/__fixtures__/legacy-visit-checks.json": "synthetic inspection and scroll cases retained for historical reader tests",
  "scripts/fixtures/smoke-single-report-rescan.json": "synthetic report of the reserved example.com",
  "lib/__fixtures__/pagegraph/real-wikipedia-2026-07-19.graphml": "graph of the capture whose meta.json is read",
  "lib/__fixtures__/pagegraph/schema-current.graphml": "synthetic schema fixture",
  "lib/__fixtures__/pagegraph/schema-provenance.expected.json": "synthetic schema fixture",
  "lib/__fixtures__/pagegraph/schema-provenance.graphml": "synthetic schema fixture",
  "lib/__fixtures__/pagegraph/schema-provenance.meta.json": "synthetic schema fixture"
});

/**
 * Classified files that a tree may lack. Each is one exact file, never a
 * directory or prefix key, and the test holds this list to the entries below.
 *
 * The 1.0 release binding exists only at the carrier commit. The release
 * contract admits nothing but added evidence files after the candidate
 * commit, so this table is the same at the candidate, where the file is
 * absent, and at the carrier, where it is present. With the rule that every
 * key must name something, no such pair could pass. Every other key must
 * still name something in the tree.
 */
export const CLASSIFIED_WHEN_PRESENT = Object.freeze([V1_BINDING_PATH]);

function priorPilotSurfaces(rootDir, studyId) {
  const dir = path.join(rootDir, "calibration");
  const surfaces = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === `${studyId}-prevalence-pilot` || !/^cname-uncloaking-.+-prevalence-pilot$/.test(name)) continue;
    if (!["pilot-labeling-authorization.json", "resolved-labels.json", "pilot-reviews.json"]
      .some(file => existsSync(path.join(dir, name, file)))) continue;
    const relative = `calibration/${name}/pilot-set.json`;
    surfaces.push({
      path: relative,
      items(root) {
        const pilot = readJson(root, relative);
        if (pilot?.studyId !== name) fail(`${relative} studyId does not match its pilot directory`);
        return arrayAt(pilot, "candidates", relative).map((candidate, index) => ({
          where: `${relative} candidates[${index}]`,
          values: [candidate?.url]
        }));
      }
    });
  }
  return surfaces;
}

/**
 * Derive the exclusion set from the tree at rootDir. Returns the sorted
 * domains and, per surface, how many records it held and how many domains
 * it contributed, so the build can print what it read.
 */
export function deriveDevelopmentExclusions({ rootDir, studyId }) {
  if (typeof rootDir !== "string" || rootDir.length === 0) fail("rootDir is required");
  const domains = new Set();
  const surfaces = [];
  for (const surface of [...DEVELOPMENT_EXCLUSION_SURFACES, ...priorPilotSurfaces(rootDir, studyId)]) {
    if (!existsSync(path.join(rootDir, surface.path))) {
      fail(`${surface.path} does not exist; a declared surface that vanished must be removed by a reviewed change, never skipped`);
    }
    const contributed = new Set();
    const items = surface.items(rootDir);
    for (const item of items) {
      const named = item.values.flatMap((value) => developmentDomainsOf(value));
      if (named.length === 0) fail(`${item.where} names no domain; the surface changed shape`);
      for (const domain of named) {
        contributed.add(domain);
        domains.add(domain);
      }
    }
    surfaces.push({ path: surface.path, records: items.length, domains: contributed.size });
  }
  return { domains: [...domains].sort(), surfaces };
}

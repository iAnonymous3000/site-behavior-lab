#!/usr/bin/env node
// node scripts/v3-local-repeatability.mjs > /tmp/v3-local-repeats.json
// Descriptive loopback experiment. Never emits the historical A/A ledger:
// v3 has different request counting rules and no v2 runtime fingerprints.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { hasIncompleteScrollV3, hasUnverifiedDocumentV3 } from "../lib/v3/schema.ts";

const repetitions = 6;
const dwell = { passiveDwellMs: 350, scrollDwellMs: 350 };
const cases = [
  { name: "first-party" },
  { name: "two-vendors", vendors: ["a", "b"] },
  { name: "mobile-scroll", mobile: true, vendors: ["a"] },
  { name: "changing-response", control: true },
  { name: "request-cap", control: true, vendors: ["a", "b"], maxRequests: 2 }
];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function spread(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const min = sorted[0], max = sorted.at(-1);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { min, median, max, range: max - min };
}

function dispersion(rows) {
  const pairs = [];
  for (let i = 0; i < rows.length; i++) {
    for (const other of rows.slice(i + 1)) {
      const left = rows[i].domains, right = other.domains;
      const union = new Set([...left, ...right]);
      // Two complete, empty observations agree. Missing coverage never gets here.
      pairs.push(union.size ? left.filter((host) => right.includes(host)).length / union.size : 1);
    }
  }
  return {
    pairs: pairs.length,
    thirdPartyDomainJaccard: spread(pairs),
    ...Object.fromEntries(["totalRequests", "thirdPartyRequests", "thirdPartyDomains", "durationMs"].map(
      (key) => [key, spread(rows.map((row) => row[key]))]
    ))
  };
}

// A/A is stricter than the ordinary temporal comparison. It requires the exact
// planned URL, single-visit conditions, page bytes and producer throughout.
export function summarizeLocalVisits(plan, attempts, { validateScanReportV3, evaluateDiffComparabilityV3 }) {
  const problems = [];
  const reports = [];
  const rows = attempts.map(({ report, receipts, pageHash, fixtureFailure }, index) => {
    const row = { repeat: index + 1, pageHash, receipts };
    if (!report) return { ...row, excluded: "scan-failed" };
    if (validateScanReportV3(report).length) return { ...row, excluded: "invalid-report" };
    const arm = report.leadArm;
    const probe = arm.probes.network;
    const evidence = {
      ...row, reportId: report.reportId, scannedAt: report.scannedAt, loadOutcome: arm.loadOutcome, network: probe,
      recordedRequests: arm.network.length, durationMs: arm.durationMs
    };
    if (fixtureFailure) return { ...evidence, excluded: fixtureFailure };
    if (report.comparisonArms.length || report.comparisons.length ||
        !isDeepStrictEqual(arm.conditions, plan.conditions) || report.targetUrl !== plan.url ||
        report.finalUrl !== plan.url || arm.finalUrl !== plan.url) {
      problems.push("visit differs from plan");
    }
    if (arm.loadOutcome !== "ok" || arm.httpStatus !== 200) return { ...evidence, excluded: "load-incomplete" };
    if (probe.status !== "complete" || probe.reason || probe.omittedCount) {
      return { ...evidence, excluded: "network-incomplete" };
    }
    if (hasIncompleteScrollV3(arm)) {
      return { ...evidence, excluded: "scroll-incomplete" };
    }
    if (hasUnverifiedDocumentV3(arm)) {
      return { ...evidence, excluded: arm.gpcPageReadbackReason };
    }
    // Independent server requests include multiplicity. Compare them against
    // the actual rows, and check the three published counts independently.
    const recorded = arm.network.map((request) => request.url).sort();
    const firstParty = new URL(plan.url).hostname;
    const third = receipts.filter((url) => new URL(url).hostname !== firstParty);
    const domains = [...new Set(third.map((url) => new URL(url).hostname))].sort();
    const { totalRequests, thirdPartyRequests, thirdPartyDomains } = arm.summary;
    if (!isDeepStrictEqual(recorded, [...receipts].sort()) || totalRequests !== receipts.length ||
        thirdPartyRequests !== third.length || thirdPartyDomains !== domains.length ||
        !isDeepStrictEqual([...new Set(arm.network.filter((r) => r.thirdParty).map((r) => r.domain))].sort(), domains)) {
      problems.push("complete report disagrees with server receipts");
    }
    reports.push(report);
    return { ...evidence, totalRequests, thirdPartyRequests, thirdPartyDomains, domains, excluded: null };
  });

  const ids = rows.flatMap((row) => row.reportId ? [row.reportId] : []);
  if (new Set(ids).size !== ids.length) problems.push("reused report ID");
  if (rows.length !== plan.repetitions) problems.push("missing or extra attempts");
  const complete = rows.filter((row) => row.excluded === null);
  if (complete.some((row) => !row.pageHash)) problems.push("missing page identity");
  if (!plan.changing && new Set(complete.map((row) => row.pageHash)).size > 1) problems.push("page changed");
  for (const [index, current] of reports.entries()) {
    for (const previous of reports.slice(0, index)) {
      if (!isDeepStrictEqual(previous.provenance, current.provenance)) problems.push("producer drift");
      if (evaluateDiffComparabilityV3(previous, current).families.network.status !== "comparable") {
        problems.push("v3 reader refused network comparison");
      }
    }
  }
  const eligible = !problems.length && complete.length >= 2 ? complete.length : 0;
  return {
    ...plan, recorded: rows.length, complete: complete.length, eligible, problems: [...new Set(problems)],
    dispersion: eligible ? dispersion(complete) : null,
    attempts: rows
  };
}

function fixture(site, index, port) {
  const changing = site.name === "changing-response";
  const vendors = changing ? [index % 2 ? "b" : "a"] : site.vendors ?? [];
  const scripts = vendors.map((name) => `http://${name}.localhost:${port}/vendor.js`);
  if (changing && index % 2) scripts.push("/extra.js");
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="icon" href="data:,"><title>Store</title><h1>Store</h1>
    <script src="/base.js"></script>
    <script>
      const fresh = !document.cookie && !localStorage.length && !sessionStorage.length;
      const mobile = innerWidth < 600 && navigator.maxTouchPoints > 0;
      fetch(fresh && mobile === ${Boolean(site.mobile)} ? "/fresh" : "/unexpected");
      document.cookie = "visit=yes; path=/";
      localStorage.setItem("marker", "yes");
      sessionStorage.setItem("marker", "yes");
      addEventListener("scroll", () => fetch("/scrolled"), { once: true });
    </script>
    ${scripts.map((src) => `<script src="${src}"></script>`).join("")}
    <div style="height:3200px"></div>`;
}

async function collect(site, port, serve, scanner) {
  const url = `http://127.0.0.1:${port}/${site.name}/`;
  const conditions = {
    device: site.mobile ? "mobile" : "desktop", gpcEnabled: false, shieldsMode: "off", consentMode: "observe",
    scrollCheck: Boolean(site.mobile), policyCheck: false, activeInputProbe: false
  };
  const attempts = [];
  for (let index = 0; index < repetitions; index++) {
    const html = fixture(site, index, port);
    const attempt = { receipts: [], report: null };
    attempts.push(attempt);
    serve((req, res) => {
      const requested = `http://${req.headers.host}${req.url}`;
      attempt.receipts.push(requested);
      const navigation = requested === url;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", navigation ? "text/html" : "application/javascript");
      if (navigation) attempt.pageHash = digest(html);
      res.end(navigation ? html : "/* local response */");
    });
    try {
      const raw = await scanner.scanSiteV3({ url, ...conditions, acquisition: "cli", egressRegion: "local" }, {
        allowLoopbackFixture: true, resolveCnameChain: async () => ({ chain: [], terminated: true }),
        ...dwell, maxRequests: site.maxRequests
      });
      attempt.report = scanner.toPublicScanReportV3(raw);
    } catch (error) {
      console.error(`${site.name} repeat ${index + 1} failed: ${error.name}`);
    } finally {
      // Each repetition has an independent process, context, cookies and cache.
      await scanner.closeSharedBrowserV3();
    }
    const hits = (target) => attempt.receipts.filter((receipt) => receipt === target).length;
    const origin = new URL(url).origin;
    if (hits(url) !== 1 || hits(origin + "/fresh") !== 1 || hits(origin + "/unexpected")) {
      attempt.fixtureFailure = "fresh-visit-not-observed";
    } else if (hits(origin + "/scrolled") !== Number(Boolean(site.mobile))) {
      attempt.fixtureFailure = "scroll-condition-mismatch";
    }
  }
  const plan = { name: site.name, url, conditions, repetitions, changing: site.name === "changing-response", maxRequests: site.maxRequests };
  const result = summarizeLocalVisits(plan, attempts, scanner);
  result.provenance = attempts.find((attempt) => attempt.report)?.report.provenance;
  return result;
}

async function run() {
  const root = path.join(import.meta.dirname, "..");
  const work = await mkdtemp(path.join(tmpdir(), "sbl-v3-repeats-"));
  const server = createServer();
  try {
    await symlink(path.join(root, "node_modules"), path.join(work, "node_modules"), "dir");
    execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.test.json", "--outDir", work], {
      cwd: root, stdio: ["ignore", 2, 2]
    });
    const load = (name) => createRequire(import.meta.url)(path.join(work, "lib/v3", name));
    const scanner = { ...load("scanner"), ...load("public-report"), ...load("schema"), ...load("runtime/watch-diff") };
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const serve = (respond) => server.removeAllListeners("request").on("request", respond);
    const fixed = [], controls = [], failures = [], ids = new Set();
    for (const site of cases) {
      const series = await collect(site, server.address().port, serve, scanner);
      (site.control ? controls : fixed).push(series);
      const capped = site.name === "request-cap";
      if (series.problems.length || series.eligible !== (capped ? 0 : repetitions)) failures.push(site.name);
      for (const row of series.attempts) {
        if (!row.reportId || ids.has(row.reportId)) failures.push("missing or reused report ID");
        ids.add(row.reportId);
        if (capped && (row.excluded !== "network-incomplete" || row.network?.reason !== "request-cap-reached" ||
            row.recordedRequests !== site.maxRequests || row.network.omittedCount !== row.receipts.length - site.maxRequests)) {
          failures.push("cap did not disclose the omitted requests");
        }
      }
      if (series.changing && (series.dispersion?.totalRequests.range !== 1 || series.dispersion.thirdPartyDomainJaccard.min !== 0)) {
        failures.push("scripted variation was not detected");
      }
    }
    console.log(JSON.stringify({
      kind: "v3-local-repeatability", repetitions, independentBrowserPerVisit: true, ...dwell,
      scope: "One machine, sequential visits to loopback fixtures. Public DNS, proxy, policy and typing are outside this experiment.",
      interpretation: "Pairwise overlaps reuse visits. Durations include dwell time. These observations cannot establish public-site stability, detector accuracy or release qualification.",
      eligibleFixedVisits: fixed.reduce((sum, series) => sum + series.eligible, 0),
      plannedFixedVisits: fixed.length * repetitions, fixed, controls, failures: [...new Set(failures)]
    }, null, 2));
    if (failures.length) process.exitCode = 1;
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await rm(work, { recursive: true, force: true });
  }
}

if (import.meta.main) run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

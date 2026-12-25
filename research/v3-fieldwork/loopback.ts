import assert from "node:assert/strict";
import http from "node:http";
import { toPublicScanReportV3 } from "../../lib/v3/public-report";
import { scanSiteV3, type ScanRequestV3, type ScanSiteV3Deps } from "../../lib/v3/scanner";
import { validateScanReportV3, type ScanArmV3 } from "../../lib/v3/schema";

// Each navigation gets its own path prefix. Join concurrent arms to the server
// log by the control script, independently of launch order, GPC or the action
// the scanner says it took. Every resource in these fixtures has a distinct URL.
export type Receipt = { url: string; method: string; gpc?: string; status: number };

function matchVisit(arm: ScanArmV3, logs: Map<string, Receipt[]>, maxRequests?: number): Receipt[] {
  if (arm.loadOutcome === "unavailable") {
    assert.deepEqual(arm.network, []);
    return [];
  }
  const marker = arm.network.find((r) => r.url.endsWith("/control.js"));
  assert.ok(marker, `${arm.armId} lacks the control script`);
  const prefix = new URL(".", marker.url).pathname;
  const log = logs.get(prefix);
  assert.ok(log, `missing or reused server log for ${prefix}`);
  logs.delete(prefix);
  const failed = log[0].status >= 400;
  assert.equal(arm.httpStatus, log[0].status);
  assert.equal(arm.loadOutcome, failed ? "http-error" : "ok");

  // A stopped request stays in the trace but must never reach the server.
  // Queries are absent from the public log. Retain them only in the
  // synthetic receiver and require a unique address even without them.
  const remaining = new Map(log.map((hit) => {
    const url = hit.url.split("?")[0];
    return [url, { ...hit, url }] as const;
  }));
  assert.equal(remaining.size, log.length, "unexpected repeat request");
  for (const row of arm.network) {
    if (row.shields.blocked) {
      assert.ok(!log.some((hit) => hit.url.split("?")[0] === row.url), `server received blocked request ${row.url}`);
    } else {
      assert.deepEqual(remaining.get(row.url), {
        url: row.url, method: row.method, gpc: row.requestHeaders.secGpc, status: row.status
      });
      remaining.delete(row.url);
    }
  }
  const omitted = Math.max(0, log.length - (maxRequests ?? log.length));
  assert.equal(remaining.size, omitted);
  assert.equal(arm.probes.network.omittedCount ?? 0, omitted);
  assert.equal(arm.probes.network.status, omitted || failed ? "partial" : "complete");
  assert.equal(arm.summary.totalRequests, log.length - omitted);
  const thirdParty = log.filter((hit) => !remaining.has(hit.url.split("?")[0]) && new URL(hit.url).hostname === "a.localhost");
  assert.equal(arm.summary.thirdPartyRequests, thirdParty.length);
  assert.equal(arm.summary.thirdPartyDomains, thirdParty.length ? 1 : 0);
  return log;
}

type FixtureControls = Pick<ScanSiteV3Deps, "adblockEngine" | "maxRequests" | "passiveDwellMs" | "scrollDwellMs" | "inputDwellMs"> & {
  repetitions?: number;
  documentStatus?: (gpc?: string) => number;
  policyStatus?: 200 | 404;
  policyHeading?: boolean;
  statement?: (round: number) => string;
  receivePost?: (path: string, syntheticBody: string) => void;
};

export async function visitSeries(
  request: Omit<ScanRequestV3, "url">,
  body: (prefix: string, port: number, round: number, gpc: boolean) => string,
  { repetitions = 1, documentStatus, policyStatus, policyHeading, statement, receivePost, ...controls }: FixtureControls = {}
) {
  const logs = new Map<string, Receipt[]>();
  const policyReads: Receipt[] = [];
  const unexpected: string[] = [];
  let port: number;
  let navigations = 0;
  let round = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    const gpc = req.headers["sec-gpc"]?.toString();
    if (url.pathname === "/" && documentStatus) res.statusCode = documentStatus(gpc);
    const hit = { url: url.href, method: req.method!, gpc, status: res.statusCode };
    res.setHeader("Cache-Control", "no-store");
    if (url.pathname === "/") {
      const prefix = `/visit-${++navigations}/`;
      logs.set(prefix, [hit]);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(`<!doctype html><html lang="en"><head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <base href="${prefix}"><link rel="icon" href="data:,"><title>Local store</title>
        </head><body><h1>Local store</h1><script src="control.js"></script>
        ${body(prefix, port, round, gpc === "1")}</body></html>`);
    } else if (policyStatus && url.pathname.endsWith("/privacy-policy")) {
      // The lead browser context opens this page after freezing its visit.
      // Count it separately so the main log cannot silently absorb the read.
      policyReads.push({ ...hit, status: policyStatus });
      res.writeHead(policyStatus, { "Content-Type": "text/html", "Set-Cookie": "policy=seen; Path=/" });
      res.end(`<!doctype html><html lang="en"><head><link rel="icon" href="data:,"></head><body>
        <script>localStorage.setItem("policy", "seen")</script>
        ${policyHeading ? "<h1>Privacy Policy</h1>" : '<nav><a href="/policy">Privacy Policy</a></nav><h1 hidden>Privacy Policy</h1>'}
        <p>${statement?.(round) ?? "We honor Global Privacy Control (GPC) signals sent by your browser."}</p>
        <p>${"The local store retains order details to process purchases and respond to returns. ".repeat(6)}</p>
        </body></html>`);
    } else {
      const entries = logs.get(`/${url.pathname.split("/")[1]}/`);
      if (entries) entries.push(hit);
      else unexpected.push(url.href);
      res.setHeader("Content-Type", "application/javascript");
      if (receivePost && req.method === "POST") {
        let data = "";
        req.setEncoding("utf8").on("data", chunk => { data += chunk; }).on("end", () => {
          receivePost(url.pathname, data);
          res.end("/* served */");
        });
      } else res.end("/* served */");
    }
  });
  async function scan() {
    const raw = await scanSiteV3(
      { url: `http://127.0.0.1:${port}/`, scrollCheck: false, activeInputProbe: false, policyCheck: false, ...request },
      {
        allowLoopbackFixture: true, disableBrowserRetry: true,
        passiveDwellMs: 350,
        scrollDwellMs: 350,
        inputDwellMs: 350,
        resolveCnameChain: async () => ({ chain: [], terminated: true }),
        ...controls
      }
    );
    assert.deepEqual(validateScanReportV3(raw), []);
    const report = toPublicScanReportV3(raw);
    assert.deepEqual(validateScanReportV3(report), []);
    assert.deepEqual(report.comparisons, raw.comparisons);
    assert.deepEqual(unexpected, []);
    const arms = [report.leadArm, ...report.comparisonArms];
    const receipts = arms.map((arm) => matchVisit(arm, logs, controls.maxRequests));
    assert.equal(logs.size, 0, "unaccounted browser visit");
    return { report, arms, receipts, policyReceipts: policyReads.splice(0) };
  }
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    port = address.port;
    const visits = [];
    for (round = 1; round <= repetitions; round++) visits.push(await scan());
    return visits;
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

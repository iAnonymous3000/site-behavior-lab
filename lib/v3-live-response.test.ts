import assert from "node:assert/strict";
import test from "node:test";
import { fixtureReceiptV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { loadTsxModule } from "./v3-test-render";
import { submitV3Visit } from "./v3/client-scan";
import { buildV3ScanBody } from "./v3/client-urls";
import { liveReportDigestV3 } from "./v3/live-response";
import type { ScanReportV3 } from "./v3/schema";
import { validateLiveResponseV3 } from "./v3/validate-live-response";

const body = buildV3ScanBody({
  url: "https://shop.example/", device: "desktop", region: "auto", comparisons: [], activeInputProbe: true
});
const now = Date.parse("2026-12-18T00:00:00.000Z");
const sent = {
  ...body, requestId: "1234567890abcdef".repeat(2), receiptVersion: 1,
  expectedScannerVersion: makeSyntheticReportV3().provenance.scannerVersion
};
const current = () => makeSyntheticReportV3({ scannedAt: new Date(now).toISOString() });
const read = (payload: Record<string, unknown>) => validateLiveResponseV3(payload, sent, now - 100, now);

test("the client rejects even a one-millisecond extension past recovery after a delayed save", () => {
  const scanTime = now - 12_619;
  const report = makeSyntheticReportV3({ scannedAt: new Date(scanTime).toISOString() });
  const receipt = fixtureReceiptV3(report, sent.requestId, now);
  const end = scanTime + 7 * 86_400_000;
  const check = (extra: number) => validateLiveResponseV3(
    { ...receipt, expiresAt: new Date(end + extra).toISOString() }, sent, scanTime, now
  );
  assert.equal(check(0).reportId, report.reportId);
  assert.throws(() => check(1), /did not match/);
});

test("an ID, path, digest, lease or request mismatch never supplies a link", () => {
  const receipt = fixtureReceiptV3(current(), sent.requestId, now);
  assert.equal(read(receipt).reportId, receipt.reportId);
  for (const [key, values] of Object.entries({
    reportId: ["20261218-" + "b".repeat(32)], reportDigest: ["0".repeat(64)],
    requestId: ["a".repeat(32)], receiptVersion: [0, "1", 2], visibility: ["public", "corpus"],
    sharePath: ["//example.org/other", receipt.sharePath + "/"], pdfPath: [receipt.apiPath],
    apiPath: ["https://elsewhere.example/", receipt.apiPath + "?v=1"], backend: ["regional-http-worker", "other"],
    issuedAt: ["2026-12-18", new Date(now + 120_000).toISOString()],
    expiresAt: [null, new Date(now).toISOString(), "2027-02-30T00:00:00Z", new Date(now + 604_800_001).toISOString()]
  })) {
    for (const value of [...values, undefined]) {
      assert.throws(() => read({ ...receipt, [key]: value }), /did not match/, key);
    }
  }
  const changed = structuredClone(receipt);
  changed.report.provenance.buildCommit = (receipt.report.provenance.buildCommit === "d".repeat(40) ? "c" : "d").repeat(40);
  assert.notEqual(changed.report.provenance.buildCommit, receipt.report.provenance.buildCommit);
  assert.throws(() => read(changed), /did not match/);
});

test("a reply cannot extend the advertised share lifetime by even a millisecond", async () => {
  const request = async (extra: number, advertisedMaxAgeDays: number | null = 2) => submitV3Visit({
    body, resolveApiUrl: path => path, advertisedMaxAgeDays,
    fetcher: async (_, init) => {
      const at = Date.now();
      const report = makeSyntheticReportV3({ scannedAt: new Date(at).toISOString() });
      const receipt = fixtureReceiptV3(report, JSON.parse(String(init.body)).requestId, at);
      return Response.json({ ...receipt, expiresAt: new Date(at + 2 * 86_400_000 + extra).toISOString() });
    }
  });
  assert.ok((await request(0)).sharePath);
  await assert.rejects(request(1), /did not match/);
  assert.ok((await request(-1)).sharePath);
  assert.ok((await request(1, null)).sharePath);
  await assert.rejects(request(5 * 86_400_000 + 1, 8), /did not match/);
});

test("a consistent envelope cannot substitute another page, arm, instrument or visit", () => {
  const change = (fn: (r: ScanReportV3) => void) => {
    const r = current();
    fn(r);
    return fixtureReceiptV3(r, sent.requestId, now);
  };
  for (const alter of [
    (r: ScanReportV3) => { r.reportId = "../other-report"; },
    (r: ScanReportV3) => { r.scannedAt = new Date(now - 3600_000).toISOString(); },
    (r: ScanReportV3) => { r.targetUrl += "checkout"; },
    (r: ScanReportV3) => { r.canonicalDomain = "other.example"; },
    (r: ScanReportV3) => { r.finalUrl += "unconfirmed-redirect"; },
    (r: ScanReportV3) => { r.provenance.acquisition = "cli"; },
    (r: ScanReportV3) => { r.provenance.scannerVersion = "sbl-v3.1.0"; },
    (r: ScanReportV3) => { r.provenance.locale = "ja-JP"; },
    (r: ScanReportV3) => { r.leadArm.conditions.device = "mobile"; },
    (r: ScanReportV3) => { r.leadArm.conditions.scrollCheck = false; },
    (r: ScanReportV3) => { r.leadArm.conditions.activeInputProbe = false; },
    (r: ScanReportV3) => { r.leadArm.conditions.policyCheck = false; },
    (r: ScanReportV3) => { r.comparisonArms.push({ ...r.leadArm, armId: "gpc-enabled" }); }
  ]) assert.throws(() => read(change(alter)));
  const redirect = change(r => {
    r.finalUrl = r.leadArm.finalUrl = "https://shop.example/en/welcome";
  });
  assert.equal(read(redirect).report.finalUrl, redirect.report.finalUrl);
  const copy = change(() => {});
  assert.throws(() => validateLiveResponseV3(copy, { ...sent, comparisons: ["gpc"] }, now, now));
});

test("a real route response binds only this POST, keeps its nonce out of storage and rejects replay", async () => {
  const saved: ScanReportV3[] = [];
  const { POST } = loadTsxModule<{ POST(req: Request): Promise<Response> }>("app/api/v3/scan/route.ts", {
    "@/lib/access-control": { assertScanAccess() {} },
    "@/lib/v3/runtime/store-context": {
      getV3RuntimeContext: async () => ({ sharePolicy: { maxAgeDays: 2, maxCount: null } }),
      persistFreshReportV3: async (_: unknown, report: ScanReportV3) => {
        saved.push(report);
        return { report, reportDigest: liveReportDigestV3(report) };
      },
      maybePruneExpiredV3Reports() {}
    },
    "@/lib/v3/scanner": {
      scanSiteV3: async (req: Record<string, unknown>) => {
        assert.equal(req.requestId, undefined);
        return makeSyntheticReportV3({ scannedAt: new Date().toISOString() });
      }
    }
  });
  let replay: Response;
  let nonce = "";
  const resolveApiUrl = (path: string) => "https://scan.example" + path;
  const result = await submitV3Visit({ body, resolveApiUrl, fetcher: async (url, init) => {
    nonce = JSON.parse(String(init.body)).requestId;
    const res = await POST(new Request(url, init));
    replay = res.clone();
    return res;
  } });
  assert.match(nonce, /^[a-f0-9]{32}$/);
  assert.equal(JSON.stringify(saved).includes(nonce), false);
  assert.deepEqual(saved.map(r => r.reportId), [result.reportId]);
  assert.equal(result.sharePath, "/v3/reports/" + result.reportId);
  await assert.rejects(submitV3Visit({ body, resolveApiUrl, fetcher: async () => replay }), /did not match.*saved.*new visit/);
  const broken = current();
  broken.leadArm.httpStatus = 0;
  assert.throws(() => read(fixtureReceiptV3(broken, sent.requestId, now)), /failed validation.*saved.*new visit.*No links/);
});

test("a compatible rollout accepts only the precise advertised producer and receipt", async () => {
  const next = sent.expectedScannerVersion.replace(/\d+$/, patch => String(Number(patch) + 1));
  const report = current();
  report.provenance.scannerVersion = next;
  const receipt = fixtureReceiptV3(report, sent.requestId, now);
  const request = { ...sent, expectedScannerVersion: next };
  assert.equal(validateLiveResponseV3(receipt, request, now, now).reportId, report.reportId);
  assert.throws(() => read(receipt), /did not match/);
  assert.throws(() => validateLiveResponseV3({ ...receipt, receiptVersion: 2 }, request, now, now), /did not match/);
  for (const version of ["sbl-v2.8.0", "sbl-v3.22.0", "sbl-v3.23.0-beta", "sbl-v3.99", "sbl-v3.023.0"]) {
    let submissions = 0;
    await assert.rejects(submitV3Visit({
      body, advertisedScannerVersion: version, resolveApiUrl: path => path,
      fetcher: async () => { submissions++; throw new Error("must not send"); }
    }), /No visit started/);
    assert.equal(submissions, 0);
  }
  let posts = 0;
  await assert.rejects(submitV3Visit({
    body, advertisedScannerVersion: next, resolveApiUrl: path => path,
    fetcher: async (_, init) => {
      posts++;
      const posted = JSON.parse(String(init.body));
      assert.equal(posted.expectedScannerVersion, next);
      assert.equal(posted.receiptVersion, 1);
      return Response.json({ ok: false, error: "Unrecognized scan option." }, { status: 400 });
    }
  }), /Refresh the page/);
  assert.equal(posts, 1, "never resubmit after an old edge refuses the new contract");
});

test("only a timing mismatch in an otherwise matching live receipt suggests checking the clock", () => {
  const receipt = fixtureReceiptV3(current(), sent.requestId, now);
  for (const offset of [-300_000, 300_000, 8 * 86_400_000]) {
    const verify = (payload: Record<string, unknown>) =>
      validateLiveResponseV3(payload, sent, now + offset - 50, now + offset);
    assert.throws(() => verify(receipt), now + offset >= Date.parse(receipt.expiresAt)
      ? /may have expired.*device.*time.*saved.*new visit.*No links/
      : /did not match.*device.*time.*saved.*new visit.*No links/);
    for (const altered of [{ requestId: "b".repeat(32) }, { reportDigest: "0".repeat(64) },
      { issuedAt: "invalid" }, { expiresAt: new Date(now - 1).toISOString() }]) {
      assert.throws(() => verify({ ...receipt, ...altered }), (e: Error) =>
        e.message.includes("did not match") && !e.message.includes("device"));
    }
  }
  assert.equal(validateLiveResponseV3(receipt, sent, now + 60_000, now + 60_000).reportId, receipt.reportId);
  // Expiry still blocks the link even when issuance is within the clock tolerance.
  const short = { ...receipt, expiresAt: new Date(now + 1000).toISOString() };
  assert.equal(validateLiveResponseV3(short, sent, now, now + 999).reportId, receipt.reportId);
  assert.throws(() => validateLiveResponseV3(short, sent, now, now + 1000), /may have expired.*device.*No links/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { chromium, errors } from "playwright";
import { ReportPdfBusyError, ReportPdfUnavailableError } from "./report-pdf-unavailable";
import { REPORT_PDF_MAX_BYTES } from "./report-pdf-limits";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "./report-resource-limits";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { renderHtmlToPdfLocallyV3, renderReportV3Pdf } from "./v3/pdf/browser-rendering-pdf";
import { dispatchScanV3 } from "./v3/runtime/worker-dispatch";
import { regionalDispatchDeadlineMsV3, resolveWholeScanDeadlineMsV3, scanResponseDeadlineMsV3 } from "./v3/scan-deadlines";
import { QUEUE_TIMEOUT_MS } from "./scan-deadlines";
import { CONTAINER_FORWARD_OPERATION_TIMEOUT_MS } from "./container-forward-response";

function regional(fetchImpl: typeof fetch, signal?: AbortSignal) {
  return dispatchScanV3({ url: "https://news.example/" }, {
    region: "eu-central", signal, fetchImpl,
    upstreams: [{ region: "eu-central", endpointUrl: "https://worker.example", hmacSecret: "example-test-key-only" }],
    defaultExecutor: async () => assert.fail("must not repeat a regional scan locally")
  });
}

function remotePdf(fetchImpl: typeof fetch, signal?: AbortSignal) {
  return renderReportV3Pdf(makeSyntheticReportV3(), {
    cloudflareBrowserRendering: { accountId: "test", apiToken: "test" },
    fetchImpl, renderDeadline: signal ? () => signal : undefined
  });
}

test("both internal readers enforce declared and decoded limits and refuse redirects", async () => {
  for (const [read, cap, mime] of [
    [remotePdf, REPORT_PDF_MAX_BYTES, "application/pdf"],
    [regional, BROWSER_V3_SCAN_RESPONSE_MAX_BYTES, "application/json"]
  ] as const) {
    for (const compressed of [false, true]) {
      let cancelled = false;
      const stream = new ReadableStream({
        start(controller) {
          if (compressed) controller.enqueue(new Uint8Array(cap + 1));
        },
        cancel() { cancelled = true; return new Promise<void>(() => {}); }
      });
      await assert.rejects(read(async (_url, init) => {
        assert.equal(init?.redirect, "error");
        const headers = new Headers({ "content-type": mime, "content-length": compressed ? "20" : String(cap + 1) });
        if (compressed) headers.set("content-encoding", "gzip");
        return new Response(stream, { headers });
      }), new RegExp(`exceeded ${cap} bytes`));
      assert.equal(cancelled, true);
    }
  }
  await assert.rejects(regional(async () => new Response(Uint8Array.of(255))), /utf-8/i);
  await assert.rejects(regional(async () => new Response('{"n":1,"n":2}')), /duplicate/i);
  await assert.rejects(remotePdf(async () => new Response("%PDF-x", {
    headers: { "content-type": "application/pdf-fake" }
  })), /invalid non-PDF/);
});

test("the upstream deadline covers uncooperative headers, late arrivals and stalled body reads", async () => {
  for (const read of [remotePdf, regional]) {
    for (const stage of ["headers", "body"]) {
      const controller = new AbortController();
      const late = Promise.withResolvers<Response>();
      const entered = Promise.withResolvers<void>();
      const cancelled = Promise.withResolvers<void>();
      const response = new Response(new ReadableStream({
        pull() { entered.resolve(); return new Promise<void>(() => {}); },
        cancel() { cancelled.resolve(); }
      }, { highWaterMark: 0 }));
      const call = read(async () => {
        if (stage === "body") return response;
        entered.resolve();
        return late.promise;
      }, controller.signal);
      await entered.promise;
      controller.abort(new DOMException("deadline reached", "TimeoutError"));
      await assert.rejects(call, read === remotePdf ? ReportPdfUnavailableError : /deadline reached/);
      late.resolve(response);
      await cancelled.promise;
    }
  }
});

test("regional scans get a bounded share of the client margin and respect shorter timeouts", () => {
  for (const arms of [0, 1, 2]) {
    const ms = regionalDispatchDeadlineMsV3(arms);
    assert.equal(resolveWholeScanDeadlineMsV3(arms), arms ? 290_000 : 170_000);
    assert.ok(ms > resolveWholeScanDeadlineMsV3(arms));
    assert.ok(ms + QUEUE_TIMEOUT_MS < scanResponseDeadlineMsV3(arms));
    assert.ok(scanResponseDeadlineMsV3(arms) < CONTAINER_FORWARD_OPERATION_TIMEOUT_MS);
    assert.equal(regionalDispatchDeadlineMsV3(arms, 30_000), 30_000);
    assert.equal(regionalDispatchDeadlineMsV3(arms, 500_000), ms);
    for (const bad of [0, -1, NaN, Infinity]) assert.throws(() => regionalDispatchDeadlineMsV3(arms, bad));
  }
});

test("a stalled PDF setup or render frees its slot, retires the launch and closes late resources", async t => {
  const bytes = new TextEncoder().encode("%PDF-1.7");
  let launches = 0;
  let nextLaunch: () => Promise<unknown>;
  t.mock.method(chromium, "launch", async (options: { timeout?: number }) => {
    assert.ok(options.timeout && options.timeout <= 30_000);
    launches++;
    return nextLaunch();
  });
  for (const stage of ["launch", "context", "page", "route", "content", "pdf"]) {
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const controller = new AbortController();
    const closed: string[] = [];
    const step = async <T>(name: string, value: T) => {
      if (stage === name) {
        entered.resolve();
        await resume.promise;
      }
      return value;
    };
    const page = {
      close: async () => { closed.push("page"); },
      route: () => step("route", undefined),
      setContent: () => step("content", undefined),
      pdf: () => step("pdf", bytes)
    };
    const context = {
      close: async () => { closed.push("context"); },
      newPage: () => step("page", page)
    };
    const browser = {
      disconnect: [] as (() => void)[],
      once(_event: string, callback: () => void) { this.disconnect.push(callback); },
      isConnected: () => true,
      close: async () => { closed.push("browser"); browser.disconnect.forEach(fn => fn()); },
      newContext: () => step("context", context)
    };
    nextLaunch = () => step("launch", browser);
    const pending = renderHtmlToPdfLocallyV3("fixture", { signal: controller.signal });
    await entered.promise;
    const queued = new AbortController();
    const waiting = renderHtmlToPdfLocallyV3("waiting", { signal: queued.signal });
    await new Promise<void>(resolve => setImmediate(resolve));
    await assert.rejects(renderHtmlToPdfLocallyV3("overlap"), ReportPdfBusyError);
    queued.abort(new DOMException("deadline", "TimeoutError"));
    await assert.rejects(waiting, { message: "Local PDF render timed out." });
    assert.equal(closed.length, 0, "a waiter must not close the active browser or page");
    controller.abort(new DOMException("deadline", "TimeoutError"));
    await assert.rejects(pending, ReportPdfUnavailableError);
    // The very next request can start even while the abandoned operation is pending.
    nextLaunch = async () => { throw new Error("fresh launch"); };
    await assert.rejects(renderHtmlToPdfLocallyV3("next"), /fresh launch/);
    resume.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(closed.includes("browser"), stage);
    if (stage !== "launch") assert.ok(closed.includes("context"), stage);
    if (stage === "page") assert.ok(closed.includes("page"), stage);
  }
  assert.equal(launches, 12);
});

test("hosted PDF requests ask for navigation and tags without uploading a temporary share address", async () => {
  const report = makeSyntheticReportV3();
  const expiry = "2026-12-30T12:00:00.000Z";
  const result = await renderReportV3Pdf(report, {
    cloudflareBrowserRendering: { accountId: "test", apiToken: "test" }, expiresAt: expiry,
    fetchImpl: async (_url, options) => {
      const { pdfOptions, html } = JSON.parse(String(options?.body));
      assert.equal(pdfOptions.tagged, true);
      assert.equal(pdfOptions.outline, true);
      assert.ok(html.includes(expiry));
      assert.ok(!html.includes("/v3/reports/"));
      return new Response("%PDF-fixture", { headers: { "content-type": "application/pdf" } });
    }
  });
  assert.equal(result.source, "cloudflare-browser-rendering");
});

test("a pending R2 write shares the finished PDF and failure logs no detail", { timeout: 4000 }, async t => {
  const report = makeSyntheticReportV3();
  const errors = t.mock.method(console, "error", () => {});
  const write = Promise.withResolvers<void>();
  let reads = 0, renders = 0;
  const options = {
    cacheStore: {
      binaryBackend: "r2" as const, async getJson() { return null; }, async putJson() {}, async delete() {},
      async getBinary() { reads++; return null; }, async putBinary() { await write.promise; }
    },
    async localHtmlToPdf() { renders++; return Buffer.from("%PDF-sample"); }
  };
  const first = await renderReportV3Pdf(report, options);
  const second = await renderReportV3Pdf(report, options);
  assert.equal(reads, 1);
  assert.equal(renders, 1);
  assert.deepEqual(second.pdf, first.pdf);
  write.reject(new Error("private cache error"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors.mock.calls.map(call => call.arguments), [["PDF cache write failed."]]);
});

test("PDF service outages and Playwright timeouts are retryable, invalid responses are not", async () => {
  for (const status of [429, 500, 502, 503, 599]) {
    await assert.rejects(remotePdf(async () => new Response(null, { status })), ReportPdfUnavailableError);
  }
  for (const status of [400, 401, 403, 404]) {
    await assert.rejects(remotePdf(async () => new Response(null, { status })), (err: Error) =>
      !(err instanceof ReportPdfUnavailableError) && err.message.endsWith("HTTP " + status));
  }
  await assert.rejects(renderReportV3Pdf(makeSyntheticReportV3(), {
    localHtmlToPdf: async () => { throw new errors.TimeoutError("private browser details"); }
  }), (err: Error) => err instanceof ReportPdfUnavailableError && !err.message.includes("private"));
});

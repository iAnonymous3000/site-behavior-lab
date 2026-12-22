import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { loadTsxModule } from "./v3-test-render";
import { ONLINE_VERSION, SLOT_REFUSAL_HEADER } from "./v3/online/protocol";
import {
  CONTAINER_FORWARD_OPERATION_TIMEOUT_MS,
  ContainerForwardResponseTooLargeError,
  ContainerForwardTimeoutError,
  forwardContainerResponseWithinDeadline
} from "./container-forward-response";

test("container forwarding preserves a bounded streaming response", async () => {
  const response = await forwardContainerResponseWithinDeadline(
    async () => new Response("12345", { status: 201, headers: { "x-test": "yes" } }),
    { timeoutMs: 1_000, maxBytes: 5 }
  );

  assert.equal(response.status, 201);
  assert.equal(response.headers.get("x-test"), "yes");
  assert.equal(await response.text(), "12345");
});

test("container dispatch loses an explicit deadline race even when it ignores abort", async () => {
  let observedSignal: AbortSignal | null = null;
  const started = Date.now();
  await assert.rejects(
    forwardContainerResponseWithinDeadline(
      async (signal) => {
        observedSignal = signal;
        return new Promise<Response>(() => undefined);
      },
      { timeoutMs: 5, maxBytes: 64 }
    ),
    (error: unknown) => error instanceof ContainerForwardTimeoutError
  );
  assert.equal((observedSignal as AbortSignal | null)?.aborted, true);
  assert.ok(Date.now() - started < 1_000, "the 5ms deadline must win, not the 300s default");
});

test("container body deadline returns without awaiting a non-cooperative read or cancel", async () => {
  let cancelled = false;
  const source = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise<void>(() => undefined);
    },
    cancel() {
      cancelled = true;
      return new Promise<void>(() => undefined);
    }
  });
  const response = await forwardContainerResponseWithinDeadline(
    async () => new Response(source),
    { timeoutMs: 5, maxBytes: 64 }
  );

  const started = Date.now();
  await assert.rejects(
    response.arrayBuffer(),
    (error: unknown) => error instanceof ContainerForwardTimeoutError
  );
  assert.equal(cancelled, true);
  assert.ok(Date.now() - started < 1_000, "the 5ms body deadline must not wait on the read or cancel");
});

test("container forwarding rejects declared and streamed oversize bodies without waiting for cancel", async () => {
  const declared = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1]));
    },
    cancel() {
      return new Promise<void>(() => undefined);
    }
  });
  const declaredStarted = Date.now();
  await assert.rejects(
    forwardContainerResponseWithinDeadline(
      async () => new Response(declared, { headers: { "content-length": "65" } }),
      { timeoutMs: 10_000, maxBytes: 64 }
    ),
    (error: unknown) => error instanceof ContainerForwardResponseTooLargeError
  );
  assert.ok(
    Date.now() - declaredStarted < 1_000,
    "a declared oversize body is refused at once, not at the 10s deadline or after cancel"
  );

  const streamed = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(40));
      controller.enqueue(new Uint8Array(25));
    },
    cancel() {
      return new Promise<void>(() => undefined);
    }
  });
  const response = await forwardContainerResponseWithinDeadline(
    async () => new Response(streamed),
    { timeoutMs: 1_000, maxBytes: 64 }
  );
  await assert.rejects(
    response.arrayBuffer(),
    (error: unknown) => error instanceof ContainerForwardResponseTooLargeError
  );
});

test("bodyless responses do not mistake representation Content-Length for body bytes", async () => {
  const response = await forwardContainerResponseWithinDeadline(
    async () => new Response(null, { headers: { "content-length": "999999" } }),
    { timeoutMs: 1_000, maxBytes: 64 }
  );
  assert.equal(response.body, null);
});

test("caller cancellation rejects dispatch even when the callback ignores it", async () => {
  const caller = new AbortController();
  const reason = new DOMException("request ended", "AbortError");
  const pending = forwardContainerResponseWithinDeadline(
    async () => new Promise<Response>(() => undefined),
    { signal: caller.signal, timeoutMs: 1_000, maxBytes: 64 }
  );
  caller.abort(reason);
  await assert.rejects(pending, (error: unknown) => error === reason);
});

test("the public container ingress applies the whole-operation forwarding boundary", async () => {
  const source = await readFile(path.join(process.cwd(), "cloudflare/container-worker.ts"), "utf8");

  assert.match(source, /import \{ forwardContainerResponseWithinDeadline \}/);
  assert.match(source, /return await forwardContainerResponseWithinDeadline\(/);
  assert.match(source, /\{ signal: request\.signal \}/);
  assert.match(source, /return containerUnavailableResponse\(request, env\)/);
});

test("a lost container reply warns only after dispatch and cannot reverse an investigation charge", async t => {
  const log = t.mock.method(console, "error", () => {});
  const charge = { id: "test-charge" };
  const released: unknown[] = [];
  let calls = 0;
  let busy = false;
  const container = {
    chargeAdmissionAttempt: async () => ({ allowed: true }),
    peekPublicScanRateLimit: async () => ({ allowed: true }),
    investigationQuota: async () => ({ allowed: true, charge }),
    releaseBusyInvestigation: async (receipt: unknown) => { released.push(receipt); },
    fetch: async () => {
      calls++;
      if (busy) return new Response(null, { status: 503, headers: { [SLOT_REFUSAL_HEADER]: "scanner-busy" } });
      throw new Error("private forwarding detail");
    }
  };
  const { default: worker } = loadTsxModule<{ default: { fetch(request: Request, env: object): Promise<Response> } }>(
    "cloudflare/container-worker.ts", { "@cloudflare/containers": { Container: class {}, getContainer: () => container } }
  );
  const send = (path: string, body: unknown) => worker.fetch(new Request("https://scanner.invalid/api/v3/" + path, {
    method: "POST", body: JSON.stringify(body), headers: {
      "content-type": "application/json", authorization: "Bearer local-fixture", "cf-connecting-ip": "192.0.2.9"
    }
  }), { SCANNER: {}, SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN: "local-fixture",
    SITE_BEHAVIOR_LAB_WORKER_BUILD_COMMIT: "4".repeat(40), SITE_BEHAVIOR_LAB_ALLOWED_ORIGIN: "https://sitebehavior.org" });
  const intent = { version: ONLINE_VERSION, origin: "https://example.org", requestId: "1".repeat(32),
    authorized: true, choices: false, markers: false, repeat: false };
  const refused = await send("scan", null);
  assert.equal(refused.status, 400);
  assert.doesNotMatch(await refused.text(), /visit/);
  assert.equal(calls, 0);
  const lost = await send("scan", { url: "https://shop.example/" });
  assert.equal(lost.status, 503);
  const message = await lost.text();
  assert.match(message, /visit may already have run.*new visit/i);
  assert.doesNotMatch(message, /private forwarding detail/);
  assert.match(await (await send("investigate", intent)).text(), /visits may already have run/i);
  assert.equal(calls, 2);
  assert.deepEqual(released, []);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(call => call.arguments)), /private forwarding detail/);
  busy = true;
  const unavailable = await send("investigate", intent);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.has(SLOT_REFUSAL_HEADER), false);
  assert.deepEqual(released, [charge]);
  assert.equal(calls, 3);
});

test("default container forwarding deadline covers 290s v3 comparison scans without aborting at 180s", async (t) => {
  assert.ok(
    CONTAINER_FORWARD_OPERATION_TIMEOUT_MS >= 300_000,
    `expected default forward timeout >= 300000ms, got ${CONTAINER_FORWARD_OPERATION_TIMEOUT_MS}`
  );
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let resolveSlow!: (value: Response) => void;
  const pending = forwardContainerResponseWithinDeadline(
    () =>
      new Promise<Response>((resolve) => {
        resolveSlow = resolve;
      })
  );
  await Promise.resolve();
  // Advance past the old 180s cutoff to 190s: the response must still succeed.
  t.mock.timers.tick(190_000);
  resolveSlow(new Response('{"ok":true}', { status: 200 }));
  const res = await pending;
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '{"ok":true}');

  // A request that truly stalls past the 300s default must still time out.
  const stalled = forwardContainerResponseWithinDeadline(
    () => new Promise<Response>(() => undefined)
  );
  await Promise.resolve();
  t.mock.timers.tick(CONTAINER_FORWARD_OPERATION_TIMEOUT_MS + 1);
  await assert.rejects(stalled, (error: unknown) => error instanceof ContainerForwardTimeoutError);
});

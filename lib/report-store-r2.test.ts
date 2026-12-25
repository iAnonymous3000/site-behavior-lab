import assert from "node:assert/strict";
import { test } from "node:test";
import {
  R2_LIST_HEAD_CONCURRENCY,
  R2_LIST_MAX_CANDIDATES,
  R2_LIST_MAX_CONTINUATION_TOKEN_CHARS,
  R2_LIST_MAX_HEAD_CANDIDATES,
  R2_LIST_MAX_PAGES,
  R2_LIST_MAX_REPORT_ENTRIES,
  R2_LIST_MAX_SIDECAR_ENTRIES,
  R2_LIST_RESPONSE_MAX_BYTES,
  R2_REPORT_RESPONSE_MAX_BYTES,
  R2_SIDECAR_RESPONSE_MAX_BYTES,
  R2_UNCOMMITTED_HEAD_GRACE_MS,
  ReportStoreListBoundsError,
  ReportStoreResponseInvalidUtf8Error,
  ReportStoreWriteConflictError,
  createR2ReportStoreBackend,
  parseListResult,
  type R2ReportStoreConfig,
  type R2ReportStoreDeps
} from "./report-store-r2";
import { SERVER_STORED_PROVENANCE_SIDECAR_MAX_BYTES } from "./report-resource-limits";

const CONFIG: R2ReportStoreConfig = {
  bucket: "reports-bucket",
  endpoint: "https://acct.r2.cloudflarestorage.com",
  accessKeyId: "ak",
  secretAccessKey: "sk",
  prefix: "reports/"
};

const VALID_ID = "20260620-0123456789abcdef0123456789abcdef";
const RETENTION = {
  createdAt: "2026-06-20T12:00:00.000Z",
  expiresAt: "2026-06-27T12:00:00.000Z"
};

function retentionHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "x-amz-meta-created-at": RETENTION.createdAt,
    "x-amz-meta-expires-at": RETENTION.expiresAt,
    ...extra
  };
}

type RecordedRequest = { method: string; url: string; headers: Record<string, string>; body: string };

/** Queue a Response to return it, or an Error to simulate a network failure. */
function recordingFetch(responses: (Response | Error)[]): { fetch: typeof fetch; requests: RecordedRequest[] } {
  const queue = [...responses];
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (input: Request): Promise<Response> => {
    const headers: Record<string, string> = {};
    input.headers.forEach((value, key) => {
      headers[key] = value;
    });
    requests.push({
      method: input.method,
      url: input.url,
      headers,
      body: input.body ? await input.clone().text() : ""
    });
    const next = queue.shift();
    if (!next) throw new Error("No queued response for request.");
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, requests };
}

function backendWith(responses: (Response | Error)[], overrides: Partial<R2ReportStoreDeps> = {}) {
  const recorder = recordingFetch(responses);
  const sleeps: number[] = [];
  const backend = createR2ReportStoreBackend(CONFIG, {
    // Skip real SigV4 signing; this exercises only the backend's HTTP behaviour.
    sign: async (input, init) => new Request(input, init),
    fetch: recorder.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...overrides
  });
  return { backend, requests: recorder.requests, sleeps };
}

test("the default R2 signer scopes a write to the auto region and S3", async () => {
  const { fetch, requests } = recordingFetch([new Response(null, { status: 200 })]);
  const backend = createR2ReportStoreBackend(CONFIG, { fetch });
  await backend.write(VALID_ID, "{}\n", RETENTION);
  assert.equal(requests.length, 1);
  assert.match(requests[0].headers.authorization, /^AWS4-HMAC-SHA256 Credential=ak\/\d{8}\/auto\/s3\/aws4_request,/);
});

test("R2 write issues a create-only PUT to the prefixed key", async () => {
  const { backend, requests } = backendWith([new Response(null, { status: 200 })]);
  await backend.write(VALID_ID, "{}\n", RETENTION);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "PUT");
  assert.equal(requests[0].url, `${CONFIG.endpoint}/reports-bucket/reports/${VALID_ID}.json`);
  assert.equal(requests[0].headers["content-length"], "3");
  assert.equal(requests[0].headers["if-none-match"], "*");
  assert.equal(requests[0].headers["x-amz-meta-created-at"], RETENTION.createdAt);
  assert.equal(requests[0].headers["x-amz-meta-expires-at"], RETENTION.expiresAt);
  assert.equal(requests[0].body, "{}\n");
});

test("R2 writes and reads the provenance sidecar beside the report key", async () => {
  const sidecar = '{"reportId":"test"}\n';
  const { backend, requests } = backendWith([
    new Response(null, { status: 200 }),
    new Response(sidecar, { status: 200 })
  ]);
  await backend.writeSidecar(VALID_ID, sidecar);
  assert.equal(await backend.readSidecar(VALID_ID), sidecar);
  assert.equal(requests[0].url, `${CONFIG.endpoint}/reports-bucket/reports/${VALID_ID}.json.provenance.json`);
  assert.equal(requests[0].method, "PUT");
  assert.equal(requests[0].headers["content-length"], String(new TextEncoder().encode(sidecar).byteLength));
  assert.equal(requests[1].method, "GET");
});

test("R2 persists content-free retention debt and maintenance markers outside report keys", async () => {
  const debt = { id: VALID_ID, scope: "bundle" as const };
  const stateXml = `<ListBucketResult>
    <Contents><Key>reports/_retention-debt/${VALID_ID}.json</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>
    <Contents><Key>reports/_retention-debt/00000000-00000000000000000000000000000000.json</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>
    <IsTruncated>false</IsTruncated>
  </ListBucketResult>`;
  const { backend, requests } = backendWith([
    new Response(null, { status: 200 }),
    new Response(null, { status: 200 }),
    new Response(stateXml, { status: 200 }),
    new Response(null, { status: 200 }),
    new Response(null, { status: 200 })
  ]);

  await backend.markRetentionDebt(debt);
  await backend.setRetentionMaintenanceRequired(true);
  assert.deepEqual(await backend.retentionState(), {
    debts: [debt],
    maintenanceRequired: true
  });
  await backend.clearRetentionDebt(debt);
  await backend.setRetentionMaintenanceRequired(false);

  assert.equal(
    new URL(requests[0].url).pathname,
    `/reports-bucket/reports/_retention-debt/${VALID_ID}.json`
  );
  assert.equal(requests[0].method, "PUT");
  assert.equal(requests[0].body, "1\n");
  assert.equal(new URL(requests[2].url).searchParams.get("prefix"), "reports/_retention-debt/");
  assert.equal(requests[3].method, "DELETE");
  assert.equal(requests[4].method, "DELETE");
});

test("R2 retention debt pagination remains recoverable beyond one service page", async () => {
  const secondId = "20260620-11111111111111111111111111111111";
  const firstPage = `<ListBucketResult>
    <Contents><Key>reports/_retention-debt/${VALID_ID}.json</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>
    <IsTruncated>true</IsTruncated><NextContinuationToken>debt-page-2</NextContinuationToken>
  </ListBucketResult>`;
  const secondPage = `<ListBucketResult>
    <Contents><Key>reports/_retention-debt/${secondId}.json.provenance.json</Key><LastModified>2026-06-20T12:00:01.000Z</LastModified></Contents>
    <IsTruncated>false</IsTruncated>
  </ListBucketResult>`;
  const { backend, requests } = backendWith([
    new Response(firstPage, { status: 200 }),
    new Response(secondPage, { status: 200 })
  ]);

  assert.deepEqual(await backend.retentionState(), {
    debts: [
      { id: VALID_ID, scope: "bundle" },
      { id: secondId, scope: "sidecar" }
    ],
    maintenanceRequired: false
  });
  assert.equal(requests.length, 2);
  assert.equal(new URL(requests[1].url).searchParams.get("continuation-token"), "debt-page-2");
  assert.equal(new URL(requests[1].url).searchParams.get("max-keys"), "1000");
});

test("R2 report and sidecar reads reject malformed UTF-8 before managed validation", async () => {
  const malformed = new Uint8Array([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d]);
  for (const read of [
    (backend: ReturnType<typeof backendWith>["backend"]) => backend.read(VALID_ID),
    (backend: ReturnType<typeof backendWith>["backend"]) => backend.readSidecar(VALID_ID)
  ]) {
    const { backend, requests } = backendWith([new Response(malformed.slice(), { status: 200 })]);
    await assert.rejects(() => read(backend), ReportStoreResponseInvalidUtf8Error);
    assert.equal(requests.length, 1, "deterministic object corruption must not be retried");
  }
});

test("R2 exact object decoding preserves a leading BOM for strict JSON rejection", async () => {
  const wire = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d, 0x0a]);
  const { backend } = backendWith([new Response(wire, { status: 200 })]);
  assert.equal((await backend.read(VALID_ID))?.contents, "\uFEFF{}\n");
});

test("R2 sidecar reads use the shared server-stored provenance cap", () => {
  assert.equal(R2_SIDECAR_RESPONSE_MAX_BYTES, SERVER_STORED_PROVENANCE_SIDECAR_MAX_BYTES);
  assert.equal(R2_SIDECAR_RESPONSE_MAX_BYTES, 16 * 1024);
});

test("R2 validates UTF-8 on successful LIST and control bodies and preserves HTTP failures", async () => {
  const malformed = new Uint8Array([0x3c, 0x78, 0xc3, 0x28, 0x3e]);
  const listed = backendWith([new Response(malformed.slice(), { status: 200 })]);
  await assert.rejects(() => listed.backend.list(), ReportStoreResponseInvalidUtf8Error);
  assert.equal(listed.requests.length, 1);

  const successfulControl = backendWith([new Response(malformed.slice(), { status: 200 })]);
  await assert.rejects(
    () => successfulControl.backend.write(VALID_ID, "{}\n"),
    ReportStoreResponseInvalidUtf8Error
  );
  assert.equal(successfulControl.requests.length, 1);

  const failedControl = backendWith([new Response(malformed.slice(), { status: 403 })]);
  await assert.rejects(
    () => failedControl.backend.write(VALID_ID, "{}\n"),
    /HTTP 403/
  );
  assert.equal(failedControl.requests.length, 1);
});

test("R2 streamed byte caps enforce actual bytes and retry an identity length mismatch", async () => {
  const underdeclared = new Uint8Array(R2_SIDECAR_RESPONSE_MAX_BYTES + 1).fill(0x20);
  const actualOverflow = backendWith([
    new Response(underdeclared, { status: 200, headers: { "content-length": "1" } }),
  ]);
  await assert.rejects(
    () => actualOverflow.backend.readSidecar(VALID_ID),
    new RegExp(`exceeded ${R2_SIDECAR_RESPONSE_MAX_BYTES} bytes`)
  );
  assert.equal(actualOverflow.requests.length, 1);

  const valid = "{}\n";
  const declaredMismatch = backendWith([
    new Response(valid, {
      status: 200,
      headers: { "content-length": String(R2_SIDECAR_RESPONSE_MAX_BYTES) }
    }),
    new Response(valid, {
      status: 200,
      headers: { "content-length": String(new TextEncoder().encode(valid).byteLength) }
    })
  ]);
  assert.equal(await declaredMismatch.backend.readSidecar(VALID_ID), valid);
  assert.equal(declaredMismatch.requests.length, 2);
  assert.deepEqual(declaredMismatch.sleeps, [250]);
});

test("R2 write declares the UTF-8 byte length rather than the JavaScript string length", async () => {
  const { backend, requests } = backendWith([new Response(null, { status: 200 })]);
  await backend.write(VALID_ID, '"snowman: ☃"\n');

  assert.equal(requests[0].headers["content-length"], "15");
});

test("R2 sidecar write is create-only", async () => {
  const { backend } = backendWith([new Response(null, { status: 412 })]);
  await assert.rejects(() => backend.writeSidecar(VALID_ID, "{}\n"), ReportStoreWriteConflictError);
});

test("R2 write rejects when the object already exists", async () => {
  const { backend } = backendWith([new Response(null, { status: 412 })]);
  await assert.rejects(() => backend.write(VALID_ID, "{}\n"), ReportStoreWriteConflictError);
});

test("R2 write retries a transient 5xx and succeeds", async () => {
  const { backend, requests, sleeps } = backendWith([
    new Response("busy", { status: 503 }),
    new Response(null, { status: 200 })
  ]);
  await backend.write(VALID_ID, "{}\n");

  assert.equal(requests.length, 2);
  assert.equal(requests[1].method, "PUT");
  assert.deepEqual(sleeps, [250]);
});

test("R2 write retries a dropped connection and succeeds", async () => {
  const { backend, requests } = backendWith([
    new Error("socket hang up"),
    new Response(null, { status: 200 })
  ]);
  await backend.write(VALID_ID, "{}\n");
  assert.equal(requests.length, 2);
});

test("R2 matching read-back allows an ambiguous write to complete", async () => {
  // First PUT lands server-side but the response is lost; the retried
  // create-only PUT then 412s. The read-back proves our write succeeded.
  const { backend, requests } = backendWith([
    new Error("socket hang up"),
    new Response(null, { status: 412 }),
    new Response("{}\n", {
      status: 200,
      headers: retentionHeaders({ "last-modified": "Fri, 20 Jun 2026 12:00:00 GMT" })
    })
  ]);
  await backend.write(VALID_ID, "{}\n", RETENTION);

  assert.equal(requests.length, 3);
  assert.equal(requests[2].method, "GET");
});

test("R2 write still rejects a 412 after a lost response when the object differs", async () => {
  const { backend } = backendWith([
    new Error("socket hang up"),
    new Response(null, { status: 412 }),
    new Response("SOMEONE-ELSES-REPORT", { status: 200 })
  ]);
  await assert.rejects(() => backend.write(VALID_ID, "{}\n"), ReportStoreWriteConflictError);
});

test("R2 ambiguous replay requires immutable retention metadata to match", async () => {
  const { backend } = backendWith([
    new Error("socket hang up"),
    new Response(null, { status: 412 }),
    new Response("{}\n", {
      status: 200,
      headers: retentionHeaders({ "x-amz-meta-expires-at": "2026-07-01T12:00:00.000Z" })
    })
  ]);
  await assert.rejects(() => backend.write(VALID_ID, "{}\n", RETENTION), ReportStoreWriteConflictError);
});

test("R2 write gives up after exhausting retries", async () => {
  const { backend, requests, sleeps } = backendWith([
    new Response(null, { status: 500 }),
    new Response(null, { status: 500 }),
    new Response(null, { status: 500 })
  ]);
  await assert.rejects(() => backend.write(VALID_ID, "{}\n"), /HTTP 500/);
  assert.equal(requests.length, 3);
  assert.deepEqual(sleeps, [250, 750]);
});

test("R2 aborts and retries each never-settling request attempt at the configured deadline", async () => {
  const signals: AbortSignal[] = [];
  let attempts = 0;
  const backend = createR2ReportStoreBackend(CONFIG, {
    sign: async (input, init) => new Request(input, init),
    fetch: ((input: Request) => {
      attempts += 1;
      signals.push(input.signal);
      return new Promise<Response>(() => undefined);
    }) as unknown as typeof fetch,
    sleep: async () => undefined,
    requestTimeoutMs: 5
  });

  await assert.rejects(() => backend.read(VALID_ID), /timed out after 5 ms/);
  assert.equal(attempts, 3);
  assert.equal(signals.every((signal) => signal.aborted), true);
});

test("R2 aborts and retries when headers arrive but the response body never completes", async () => {
  const signals: AbortSignal[] = [];
  let attempts = 0;
  const backend = createR2ReportStoreBackend(CONFIG, {
    sign: async (input, init) => new Request(input, init),
    fetch: ((input: Request) => {
      attempts += 1;
      signals.push(input.signal);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("partial"));
        }
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    }) as unknown as typeof fetch,
    sleep: async () => undefined,
    requestTimeoutMs: 5
  });

  await assert.rejects(() => backend.read(VALID_ID), /timed out after 5 ms/);
  assert.equal(attempts, 3);
  assert.equal(signals.every((signal) => signal.aborted), true);
});

test("R2 never dispatches or retries an operation whose execution signal is already aborted", async () => {
  let signCalls = 0;
  let fetchCalls = 0;
  let sleepCalls = 0;
  const backend = createR2ReportStoreBackend(CONFIG, {
    sign: async (input, init) => {
      signCalls += 1;
      return new Request(input, init);
    },
    fetch: (async () => {
      fetchCalls += 1;
      return new Response(null, { status: 200 });
    }) as typeof fetch,
    sleep: async () => {
      sleepCalls += 1;
    }
  });
  const controller = new AbortController();
  const reason = new DOMException("stale publication", "AbortError");
  controller.abort(reason);

  await assert.rejects(() => backend.read(VALID_ID, { signal: controller.signal }), (error) => error === reason);
  assert.equal(signCalls, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(sleepCalls, 0);
});

test("R2 external abort interrupts retry backoff and prevents a second dispatch", async () => {
  let fetchCalls = 0;
  let releaseSleep: () => void = () => undefined;
  let announceSleep: () => void = () => undefined;
  const sleepStarted = new Promise<void>((resolve) => {
    announceSleep = resolve;
  });
  const heldSleep = new Promise<void>((resolve) => {
    releaseSleep = resolve;
  });
  const backend = createR2ReportStoreBackend(CONFIG, {
    sign: async (input, init) => new Request(input, init),
    fetch: (async () => {
      fetchCalls += 1;
      return new Response("busy", { status: 503 });
    }) as typeof fetch,
    sleep: async () => {
      announceSleep();
      await heldSleep;
    }
  });
  const controller = new AbortController();
  const reason = new DOMException("lease fenced", "AbortError");
  const reading = backend.read(VALID_ID, { signal: controller.signal });
  await sleepStarted;
  controller.abort(reason);

  await assert.rejects(() => reading, (error) => error === reason);
  assert.equal(fetchCalls, 1);
  releaseSleep();
});

test("R2 abort while signing rejects promptly and never dispatches the late signed request", async () => {
  let resolveSigner: (request: Request) => void = () => undefined;
  let announceSigner: () => void = () => undefined;
  const signerStarted = new Promise<void>((resolve) => {
    announceSigner = resolve;
  });
  let fetchCalls = 0;
  const backend = createR2ReportStoreBackend(CONFIG, {
    sign: async (input, init) => {
      announceSigner();
      return new Promise<Request>((resolve) => {
        resolveSigner = () => resolve(new Request(input, init));
      });
    },
    fetch: (async () => {
      fetchCalls += 1;
      return new Response(null, { status: 200 });
    }) as typeof fetch
  });
  const controller = new AbortController();
  const reason = new DOMException("publication deadline", "TimeoutError");
  const reading = backend.read(VALID_ID, { signal: controller.signal });
  await signerStarted;
  controller.abort(reason);

  await assert.rejects(() => reading, (error) => error === reason);
  resolveSigner(new Request(`${CONFIG.endpoint}/unused`));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(fetchCalls, 0);
});

test("R2 explicitly gives fetch the execution signal even when a custom signer drops it", async () => {
  let observedSignal: AbortSignal | undefined;
  let announceFetch: () => void = () => undefined;
  const fetchStarted = new Promise<void>((resolve) => {
    announceFetch = resolve;
  });
  let fetchCalls = 0;
  const backend = createR2ReportStoreBackend(CONFIG, {
    // Deliberately discard init to model a faulty/custom signer.
    sign: async (input) => new Request(input),
    fetch: ((_input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls += 1;
      observedSignal = init?.signal ?? undefined;
      announceFetch();
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return reject(new Error("missing execution signal"));
        const onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
    }) as typeof fetch
  });
  const controller = new AbortController();
  const reason = new DOMException("stale generation", "AbortError");
  const reading = backend.read(VALID_ID, { signal: controller.signal });
  await fetchStarted;
  controller.abort(reason);

  await assert.rejects(() => reading, (error) => error === reason);
  assert.equal(fetchCalls, 1);
  assert.equal(observedSignal?.aborted, true);
});

test("R2 write does not retry a non-retryable client error", async () => {
  const { backend, requests } = backendWith([new Response(null, { status: 403 })]);
  await assert.rejects(() => backend.write(VALID_ID, "{}\n"), /HTTP 403/);
  assert.equal(requests.length, 1);
});

test("R2 read retries a transient failure and succeeds", async () => {
  const { backend, requests } = backendWith([
    new Error("read ECONNRESET"),
    new Response("REPORT-JSON", { status: 200, headers: { "last-modified": "Fri, 20 Jun 2026 12:00:00 GMT" } })
  ]);
  const blob = await backend.read(VALID_ID);
  assert.equal(blob?.contents, "REPORT-JSON");
  assert.equal(requests.length, 2);
});

test("R2 read returns contents and immutable retention metadata", async () => {
  const lastModified = "Fri, 20 Jun 2026 12:00:00 GMT";
  const { backend } = backendWith([
    new Response("REPORT-JSON", { status: 200, headers: retentionHeaders({ "last-modified": lastModified }) })
  ]);

  assert.deepEqual(await backend.read(VALID_ID), {
    contents: "REPORT-JSON",
    retention: RETENTION
  });
});

test("R2 read treats missing or malformed custom retention metadata as unknown", async () => {
  for (const metadata of [
    null,
    { ...RETENTION, createdAt: "invalid" },
    { createdAt: RETENTION.expiresAt, expiresAt: RETENTION.createdAt },
    { ...RETENTION, expiresAt: RETENTION.expiresAt.replace(".000Z", "Z") }
  ]) {
    const headers = metadata && {
      "x-amz-meta-created-at": metadata.createdAt, "x-amz-meta-expires-at": metadata.expiresAt
    };
    const { backend } = backendWith([new Response("REPORT-JSON", { headers: headers ?? {} })]);
    assert.equal((await backend.read(VALID_ID))?.retention, null);
  }
});

test("R2 report, sidecar, and list reads enforce operation-specific decompressed byte caps", async () => {
  for (const scenario of [
    {
      maxBytes: R2_REPORT_RESPONSE_MAX_BYTES,
      run: (responses: Response[]) => backendWith(responses).backend.read(VALID_ID)
    },
    {
      maxBytes: R2_SIDECAR_RESPONSE_MAX_BYTES,
      run: (responses: Response[]) => backendWith(responses).backend.readSidecar(VALID_ID)
    },
    {
      maxBytes: R2_LIST_RESPONSE_MAX_BYTES,
      run: (responses: Response[]) => backendWith(responses).backend.list()
    }
  ]) {
    let cancellations = 0;
    const responses = [declaredOversizedResponse(scenario.maxBytes, () => { cancellations += 1; })];
    await assert.rejects(() => scenario.run(responses), /exceeded .* bytes/);
    assert.equal(cancellations, 1);
  }
});

test("R2 read returns null for a missing object", async () => {
  const { backend } = backendWith([new Response(null, { status: 404 })]);
  assert.equal(await backend.read(VALID_ID), null);
});

test("R2 remove tolerates a missing object", async () => {
  const { backend, requests } = backendWith([
    new Response(null, { status: 404 }),
    new Response(null, { status: 404 })
  ]);
  await backend.remove(VALID_ID);
  assert.match(requests[0].url, /\.json\.provenance\.json$/);
  assert.equal(requests[0].method, "DELETE");
  assert.match(requests[1].url, new RegExp(`${VALID_ID}\\.json$`));
});

test("R2 remove attempts both halves when one delete fails", async () => {
  const { backend, requests } = backendWith([
    new Response("denied", { status: 403 }),
    new Response(null, { status: 200 })
  ]);
  await assert.rejects(() => backend.remove(VALID_ID), /HTTP 403/);
  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /\.json\.provenance\.json$/);
  assert.match(requests[1].url, new RegExp(`${VALID_ID}\\.json$`));
});

test("R2 list paginates, keeps valid ids, and reads retention independently of rewrite time", async () => {
  const otherId = "20260619-ffffffffffffffffffffffffffffffff";
  const page1 = `<?xml version="1.0"?>
    <ListBucketResult>
      <Contents><Key>reports/${VALID_ID}.json</Key><LastModified>2030-01-01T00:00:00.000Z</LastModified></Contents>
      <Contents><Key>reports/${otherId}.json.provenance.json</Key><LastModified>2026-06-19T08:00:01.000Z</LastModified></Contents>
      <Contents><Key>reports/not-a-report.txt</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>
      <IsTruncated>true</IsTruncated>
      <NextContinuationToken>TOKEN123</NextContinuationToken>
    </ListBucketResult>`;
  const page2 = `<?xml version="1.0"?>
    <ListBucketResult>
      <Contents><Key>reports/${otherId}.json</Key><LastModified>2026-06-19T08:00:00.000Z</LastModified></Contents>
      <Contents><Key>reports/${VALID_ID}.json.provenance.json</Key><LastModified>2026-06-20T12:00:01.000Z</LastModified></Contents>
      <IsTruncated>false</IsTruncated>
    </ListBucketResult>`;

  const { backend, requests } = backendWith([
    new Response(page1, { status: 200 }),
    new Response(page2, { status: 200 }),
    new Response(null, { status: 200, headers: retentionHeaders() }),
    new Response(null, {
      status: 200,
      headers: {
        "x-amz-meta-created-at": "2026-06-19T08:00:00.000Z",
        "x-amz-meta-expires-at": "2026-06-26T08:00:00.000Z"
      }
    })
  ]);

  const entries = await backend.list();
  assert.deepEqual(
    entries.map((entry) => entry.id),
    [VALID_ID, otherId]
  );
  assert.deepEqual(entries[0].retention, RETENTION);
  assert.equal(entries.every((entry) => entry.committed), true);
  assert.equal(entries[0].lastModifiedMs, Date.parse("2030-01-01T00:00:00.000Z"));
  assert.ok(requests[1].url.includes("continuation-token=TOKEN123"));
  assert.equal(requests[2].method, "HEAD");
  assert.equal(requests[3].method, "HEAD");
});

test("R2 treats continuation tokens as opaque XML text and forwards the exact single-decoded value", async () => {
  const encodedToken = "opaque&amp;lt;token";
  const exactToken = "opaque&lt;token";
  const first = `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
    <IsTruncated>true</IsTruncated>
    <NextContinuationToken>${encodedToken}</NextContinuationToken>
  </ListBucketResult>`;
  const second = listPage();
  const { backend, requests } = backendWith([
    new Response(first, { status: 200 }),
    new Response(second, { status: 200 })
  ]);

  assert.deepEqual(await backend.list(), []);
  assert.equal(new URL(requests[1].url).searchParams.get("continuation-token"), exactToken);
  assert.equal(
    parseListResult(
      `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>&#38;lt;</NextContinuationToken></ListBucketResult>`,
      "reports/"
    ).nextContinuationToken,
    "&lt;"
  );
});

test("R2 LIST rejects malformed roots and ambiguous or missing truncation state", () => {
  for (const xml of [
    `<NotListBucketResult><IsTruncated>false</IsTruncated></NotListBucketResult>`,
    `<ListBucketResult></ListBucketResult>`,
    `<ListBucketResult><IsTruncated>FALSE</IsTruncated></ListBucketResult>`,
    `<ListBucketResult><IsTruncated>false</IsTruncated><IsTruncated>false</IsTruncated></ListBucketResult>`,
    `<ListBucketResult><IsTruncated>false</IsTruncated><NextContinuationToken>unexpected</NextContinuationToken></ListBucketResult>`,
    `<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>`
  ]) {
    assert.throws(() => parseListResult(xml, "reports/"), ReportStoreListBoundsError);
  }
});

test("R2 list rejects missing, repeated, cyclic, and oversized continuation tokens before HEAD work", async () => {
  for (const pages of [
    [listPage({ truncated: true })],
    [
      listPage({ nextContinuationToken: "same-token" }),
      listPage({ nextContinuationToken: "same-token" })
    ],
    [
      listPage({ nextContinuationToken: "token-a" }),
      listPage({ nextContinuationToken: "token-b" }),
      listPage({ nextContinuationToken: "token-a" })
    ],
    [listPage({ nextContinuationToken: "x".repeat(R2_LIST_MAX_CONTINUATION_TOKEN_CHARS + 1) })]
  ]) {
    const { backend, requests } = backendWith(
      pages.map((page) => new Response(page, { status: 200 }))
    );
    await assert.rejects(() => backend.list(), ReportStoreListBoundsError);
    assert.equal(requests.every((request) => request.method === "GET"), true);
  }
});

test("R2 list refuses a pagination stream that exceeds the finite page budget", async () => {
  const pages = Array.from({ length: R2_LIST_MAX_PAGES }, (_, index) =>
    new Response(listPage({ nextContinuationToken: `token-${index + 1}` }), { status: 200 })
  );
  const { backend, requests } = backendWith(pages);

  await assert.rejects(
    () => backend.list(),
    new RegExp(`exceeded ${R2_LIST_MAX_PAGES} pages`)
  );
  assert.equal(requests.length, R2_LIST_MAX_PAGES);
  assert.equal(requests.every((request) => request.method === "GET"), true);
});

test("R2 list caps aggregate report and sidecar records before retaining oversized arrays", async () => {
  for (const scenario of [
    {
      count: R2_LIST_MAX_REPORT_ENTRIES + 1,
      page: (ids: string[]) => listPage({ reportIds: ids }),
      message: `exceeded ${R2_LIST_MAX_REPORT_ENTRIES} report entries`
    },
    {
      count: R2_LIST_MAX_SIDECAR_ENTRIES + 1,
      page: (ids: string[]) => listPage({ sidecarIds: ids }),
      message: `exceeded ${R2_LIST_MAX_SIDECAR_ENTRIES} sidecar entries`
    }
  ]) {
    const ids = Array.from({ length: scenario.count }, (_, index) => listReportId(index));
    const splitAt = Math.floor((scenario.count - 1) / 2);
    const { backend, requests } = backendWith([
      new Response(
        listPageContents(scenario.page(ids.slice(0, splitAt)), "next-page"),
        { status: 200 }
      ),
      new Response(scenario.page(ids.slice(splitAt)), { status: 200 })
    ]);
    await assert.rejects(() => backend.list(), new RegExp(scenario.message));
    assert.deepEqual(requests.map((request) => request.method), ["GET", "GET"]);
  }
});

test("R2 list caps the unique report/sidecar union before maps or metadata requests grow", async () => {
  const reportCount = Math.floor(R2_LIST_MAX_CANDIDATES / 2) + 1;
  const sidecarCount = R2_LIST_MAX_CANDIDATES - reportCount + 1;
  const reportIds = Array.from({ length: reportCount }, (_, index) => listReportId(index));
  const sidecarIds = Array.from(
    { length: sidecarCount },
    (_, index) => listReportId(reportCount + index)
  );
  const { backend, requests } = backendWith([
    new Response(listPage({ reportIds, sidecarIds }), { status: 200 })
  ]);

  await assert.rejects(
    () => backend.list(),
    new RegExp(`exceeded ${R2_LIST_MAX_CANDIDATES} unique report candidates`)
  );
  assert.deepEqual(requests.map((request) => request.method), ["GET"]);
});

test("R2 list reads at most its bounded retention HEADs and returns the other candidates unread", async () => {
  // Past the bound the listing used to throw before any HEAD, and prune lists
  // before it deletes, so a store that got past the bound could never be
  // pruned back under it. Committed bundles are read before report-only ones,
  // oldest first: here the newest committed bundle and an aged orphan wait.
  const committedIds = Array.from(
    { length: R2_LIST_MAX_HEAD_CANDIDATES + 1 },
    (_, index) => listReportId(index)
  );
  const [newestId] = committedIds;
  const orphanId = listReportId(committedIds.length);
  const page = listPage({ reportIds: committedIds.slice(1), sidecarIds: committedIds }).replace(
    "<IsTruncated>",
    `<Contents><Key>reports/${newestId}.json</Key><LastModified>2026-06-21T12:00:00.000Z</LastModified></Contents>` +
      `<Contents><Key>reports/${orphanId}.json</Key><LastModified>2026-06-19T12:00:00.000Z</LastModified></Contents>` +
      "<IsTruncated>"
  );
  const { backend, requests } = backendWith([
    new Response(page, { status: 200 }),
    ...Array.from(
      { length: R2_LIST_MAX_HEAD_CANDIDATES },
      () => new Response(null, { status: 200, headers: retentionHeaders() })
    )
  ]);

  const entries = await backend.list();
  const heads = requests.filter((request) => request.method === "HEAD");
  assert.equal(heads.length, R2_LIST_MAX_HEAD_CANDIDATES);
  assert.equal(heads.some((request) => request.url.endsWith(`/${newestId}.json`)), false);
  assert.equal(heads.some((request) => request.url.endsWith(`/${orphanId}.json`)), false);
  assert.equal(entries.length, committedIds.length + 1);
  assert.deepEqual(
    entries.filter((entry) => entry.retentionUnread),
    [
      {
        id: newestId,
        lastModifiedMs: Date.parse("2026-06-21T12:00:00.000Z"),
        retention: null,
        reportPresent: true,
        sidecarPresent: true,
        committed: true,
        retentionUnread: true
      },
      {
        id: orphanId,
        lastModifiedMs: Date.parse("2026-06-19T12:00:00.000Z"),
        retention: null,
        reportPresent: true,
        sidecarPresent: false,
        committed: false,
        retentionUnread: true
      }
    ]
  );
  assert.equal(
    entries.filter((entry) => !entry.retentionUnread).every((entry) => entry.committed && entry.retention !== null),
    true
  );
});

test("R2 list exposes reports without sidecars as uncommitted bundles without issuing HEAD", async () => {
  const now = Date.parse("2026-07-14T12:00:00.000Z");
  const recent = new Date(now - R2_UNCOMMITTED_HEAD_GRACE_MS + 1_000).toISOString();
  const page = `<?xml version="1.0"?>
    <ListBucketResult>
      <Contents><Key>reports/${VALID_ID}.json</Key><LastModified>${recent}</LastModified></Contents>
      <IsTruncated>false</IsTruncated>
    </ListBucketResult>`;
  const { backend, requests } = backendWith([new Response(page, { status: 200 })], { now: () => now });

  const entries = await backend.list();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].committed, false);
  assert.equal(entries[0].reportPresent, true);
  assert.equal(entries[0].sidecarPresent, false);
  assert.deepEqual(requests.map((request) => request.method), ["GET"]);
});

test("R2 bounded-HEADs old report-only bundles so immutable expiry can be reconciled", async () => {
  const now = Date.parse("2026-07-14T12:00:00.000Z");
  const old = new Date(now - R2_UNCOMMITTED_HEAD_GRACE_MS - 1).toISOString();
  const page = `<?xml version="1.0"?>
    <ListBucketResult>
      <Contents><Key>reports/${VALID_ID}.json</Key><LastModified>${old}</LastModified></Contents>
      <IsTruncated>false</IsTruncated>
    </ListBucketResult>`;
  const { backend, requests } = backendWith([
    new Response(page, { status: 200 }),
    new Response(null, { status: 200, headers: retentionHeaders() })
  ], { now: () => now });

  const entries = await backend.list();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].committed, false);
  assert.deepEqual(entries[0].retention, RETENTION);
  assert.deepEqual(requests.map((request) => request.method), ["GET", "HEAD"]);
});

test("R2 retention HEAD does not treat the stored object Content-Length as a response body", async () => {
  const page = `<ListBucketResult>
    <Contents><Key>reports/${VALID_ID}.json</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>
    <Contents><Key>reports/${VALID_ID}.json.provenance.json</Key><LastModified>2026-06-20T12:00:01.000Z</LastModified></Contents>
    <IsTruncated>false</IsTruncated>
  </ListBucketResult>`;
  const { backend, requests } = backendWith([
    new Response(page, { status: 200 }),
    new Response(null, {
      status: 200,
      headers: retentionHeaders({ "content-length": String(R2_REPORT_RESPONSE_MAX_BYTES) })
    })
  ]);

  const entries = await backend.list();
  assert.deepEqual(entries[0].retention, RETENTION);
  assert.deepEqual(requests.map((request) => request.method), ["GET", "HEAD"]);
});

test("R2 list fails loudly when a report-and-sidecar candidate HEAD fails", async () => {
  const page = `<?xml version="1.0"?>
    <ListBucketResult>
      <Contents><Key>reports/${VALID_ID}.json</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>
      <Contents><Key>reports/${VALID_ID}.json.provenance.json</Key><LastModified>2026-06-20T12:00:01.000Z</LastModified></Contents>
      <IsTruncated>false</IsTruncated>
    </ListBucketResult>`;
  const { backend, requests } = backendWith([
    new Response(page, { status: 200 }),
    new Response("denied", { status: 403 })
  ]);

  await assert.rejects(() => backend.list(), /Failed to read report metadata \(HTTP 403\)/);
  assert.deepEqual(requests.map((request) => request.method), ["GET", "HEAD"]);
});

test("R2 list bounds concurrent retention HEAD requests", async () => {
  const ids = Array.from(
    { length: R2_LIST_HEAD_CONCURRENCY * 2 + 3 },
    (_, index) => `20260620-${index.toString(16).padStart(32, "0")}`
  );
  const page = `<ListBucketResult>${ids
    .flatMap((id) => [
      `<Contents><Key>reports/${id}.json</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>`,
      `<Contents><Key>reports/${id}.json.provenance.json</Key><LastModified>2026-06-20T12:00:01.000Z</LastModified></Contents>`
    ])
    .join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`;
  let activeHeads = 0;
  let maxActiveHeads = 0;
  let headCalls = 0;
  const backend = createR2ReportStoreBackend(CONFIG, {
    sign: async (input, init) => new Request(input, init),
    fetch: (async (input: Request): Promise<Response> => {
      if (input.method === "GET") return new Response(page, { status: 200 });
      if (input.method !== "HEAD") throw new Error(`Unexpected ${input.method} request.`);
      headCalls += 1;
      activeHeads += 1;
      maxActiveHeads = Math.max(maxActiveHeads, activeHeads);
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      activeHeads -= 1;
      return new Response(null, { status: 200, headers: retentionHeaders() });
    }) as unknown as typeof fetch,
    sleep: async () => undefined
  });

  const entries = await backend.list();
  assert.equal(entries.length, ids.length);
  assert.equal(headCalls, ids.length);
  assert.ok(maxActiveHeads > 1);
  assert.ok(maxActiveHeads <= R2_LIST_HEAD_CONCURRENCY);
});

test("R2 list stops sending retention HEADs after one fails, and rejects only once the HEADs in flight have settled", async () => {
  const ids = Array.from(
    { length: R2_LIST_HEAD_CONCURRENCY * 4 },
    (_, index) => `20260620-${index.toString(16).padStart(32, "0")}`
  );
  const page = `<ListBucketResult>${ids
    .flatMap((id) => [
      `<Contents><Key>reports/${id}.json</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>`,
      `<Contents><Key>reports/${id}.json.provenance.json</Key><LastModified>2026-06-20T12:00:01.000Z</LastModified></Contents>`
    ])
    .join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`;
  let activeHeads = 0;
  let headCalls = 0;
  const backend = createR2ReportStoreBackend(CONFIG, {
    sign: async (input, init) => new Request(input, init),
    fetch: (async (input: Request): Promise<Response> => {
      if (input.method === "GET") return new Response(page, { status: 200 });
      if (input.method !== "HEAD") throw new Error(`Unexpected ${input.method} request.`);
      headCalls += 1;
      // A committed candidate whose metadata cannot be read fails the listing.
      if (headCalls === 1) return new Response(null, { status: 403 });
      activeHeads += 1;
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      activeHeads -= 1;
      return new Response(null, { status: 200, headers: retentionHeaders() });
    }) as unknown as typeof fetch,
    sleep: async () => undefined
  });

  let inFlightAtRejection = -1;
  let headsAtRejection = -1;
  await assert.rejects(
    backend.list().catch((error: unknown) => {
      inFlightAtRejection = activeHeads;
      headsAtRejection = headCalls;
      throw error;
    }),
    /Failed to read report metadata \(HTTP 403\)/
  );
  assert.equal(inFlightAtRejection, 0, "no retention HEAD is still in flight when the list rejects");
  await new Promise<void>((resolve) => setTimeout(resolve, 50));
  assert.equal(headCalls, headsAtRejection, "no retention HEAD starts after the list rejects");
  assert.ok(headCalls < ids.length, `the pool stops taking ids after the failure (${headCalls} of ${ids.length})`);
});

test("R2 surfaces a sidecar-only deletion orphan and permits a later retry", async () => {
  const page = `<?xml version="1.0"?>
    <ListBucketResult>
      <Contents><Key>reports/${VALID_ID}.json.provenance.json</Key><LastModified>2026-06-20T12:00:01.000Z</LastModified></Contents>
      <IsTruncated>false</IsTruncated>
    </ListBucketResult>`;
  const { backend, requests } = backendWith([
    new Response(page, { status: 200 }),
    new Response("denied", { status: 403 }),
    new Response(page, { status: 200 }),
    new Response(null, { status: 204 })
  ]);

  const first = await backend.list();
  assert.deepEqual(first, [
    {
      id: VALID_ID,
      lastModifiedMs: Date.parse("2026-06-20T12:00:01.000Z"),
      retention: null,
      reportPresent: false,
      sidecarPresent: true,
      committed: false
    }
  ]);
  await assert.rejects(() => backend.removeSidecar(VALID_ID), /HTTP 403/);

  assert.equal((await backend.list())[0].reportPresent, false);
  await backend.removeSidecar(VALID_ID);
  assert.deepEqual(requests.map((request) => request.method), ["GET", "DELETE", "GET", "DELETE"]);
  assert.equal(requests.some((request) => request.method === "HEAD"), false);
});

test("parseListResult ignores keys outside the prefix", () => {
  const xml = `<ListBucketResult>
    <Contents><Key>other/${VALID_ID}.json</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>
    <IsTruncated>false</IsTruncated>
  </ListBucketResult>`;
  assert.deepEqual(parseListResult(xml, "reports/").entries, []);
});

test("R2 status reports the bucket and prefix", () => {
  const { backend } = backendWith([]);
  assert.deepEqual(backend.status(), {
    kind: "r2",
    bucket: "reports-bucket",
    prefix: "reports/",
    configuredPath: true
  });
});

function declaredOversizedResponse(maxBytes: number, onCancel: () => void): Response {
  return new Response(
    new ReadableStream<Uint8Array>({ cancel: onCancel }),
    { status: 200, headers: { "content-length": String(maxBytes + 1) } }
  );
}

function listReportId(index: number): string {
  return `20260620-${index.toString(16).padStart(32, "0")}`;
}

function listPage(options: {
  reportIds?: string[];
  sidecarIds?: string[];
  truncated?: boolean;
  nextContinuationToken?: string;
} = {}): string {
  const contents = [
    ...(options.reportIds ?? []).map(
      (id) => `<Contents><Key>reports/${id}.json</Key><LastModified>2026-06-20T12:00:00.000Z</LastModified></Contents>`
    ),
    ...(options.sidecarIds ?? []).map(
      (id) => `<Contents><Key>reports/${id}.json.provenance.json</Key><LastModified>2026-06-20T12:00:01.000Z</LastModified></Contents>`
    )
  ].join("");
  const truncated = options.truncated ?? options.nextContinuationToken !== undefined;
  const token = options.nextContinuationToken === undefined
    ? ""
    : `<NextContinuationToken>${options.nextContinuationToken}</NextContinuationToken>`;
  return `<ListBucketResult>${contents}<IsTruncated>${truncated}</IsTruncated>${token}</ListBucketResult>`;
}

function listPageContents(page: string, nextContinuationToken: string): string {
  return page.replace(
    "<IsTruncated>false</IsTruncated>",
    `<IsTruncated>true</IsTruncated><NextContinuationToken>${nextContinuationToken}</NextContinuationToken>`
  );
}

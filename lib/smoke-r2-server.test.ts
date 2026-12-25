import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createS3R2BlobStoreV3, pdfBlobKeyV3 } from "./v3/storage/blob-store";

type SmokeR2Server = {
  host: string;
  port: number;
  waitForObject(key: string, signal: AbortSignal): Promise<Buffer>;
  snapshot(): Array<{ key: string; body: string; headers: Record<string, string> }>;
  close(): Promise<void>;
};

type SmokeR2Helpers = {
  startSmokeR2Server(options: { bucket: string; host?: string }): Promise<SmokeR2Server>;
};

const nativeImport = new Function("specifier", "return import(specifier)") as <T>(
  specifier: string
) => Promise<T>;
const helpers = nativeImport<SmokeR2Helpers>(
  pathToFileURL(path.join(process.cwd(), "scripts", "smoke-r2-server.mjs")).href
);

test("Docker smoke R2 endpoint supports conditional writes, list, metadata readback, and delete", async () => {
  const { startSmokeR2Server } = await helpers;
  const server = await startSmokeR2Server({ bucket: "smoke-bucket" });
  const endpoint = `http://${server.host}:${server.port}/smoke-bucket`;
  const key = "reports/20260719-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json";
  const objectUrl = `${endpoint}/${key}`;
  const metadata = {
    "x-amz-meta-created-at": "2026-07-19T00:00:00.000Z",
    "x-amz-meta-expires-at": "2026-07-26T00:00:00.000Z"
  };

  try {
    assert.equal(server.host, "127.0.0.1");
    const created = await fetch(objectUrl, {
      method: "PUT",
      headers: { "if-none-match": "*", ...metadata },
      body: '{"schemaVersion":2}\n'
    });
    assert.equal(created.status, 200);
    assert.equal((await fetch(objectUrl, { method: "PUT", headers: { "if-none-match": "*" }, body: "x" })).status, 412);

    const listed = await fetch(`${endpoint}?list-type=2&prefix=reports%2F`).then((response) => response.text());
    assert.match(listed, new RegExp(`<Key>${RegExp.escape(key)}</Key>`));

    const head = await fetch(objectUrl, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("x-amz-meta-created-at"), metadata["x-amz-meta-created-at"]);
    assert.equal(await fetch(objectUrl).then((response) => response.text()), '{"schemaVersion":2}\n');
    assert.deepEqual(server.snapshot().map((object) => object.key), [key]);

    assert.equal((await fetch(objectUrl, { method: "DELETE" })).status, 204);
    assert.equal((await fetch(objectUrl)).status, 404);
  } finally {
    await server.close();
  }
});

test("v3 R2 writes keep their byte length when a server route forwards the signed body as a stream", async () => {
  const { startSmokeR2Server } = await helpers;
  const server = await startSmokeR2Server({ bucket: "smoke-bucket" });
  const endpoint = `http://${server.host}:${server.port}`;
  // Next rebuilds Request inputs from their streams and explicit headers.
  // A plain fetch of the original Request can infer a length and hide this bug.
  const forward: typeof fetch = async (input, init) => {
    assert.ok(input instanceof Request);
    const { method, headers, body } = input;
    const options = { method, headers, body, signal: init?.signal, duplex: "half" };
    return fetch(input.url, options);
  };
  try {
    const json = JSON.stringify({ title: "café 東京" });
    const missing = new Request(`${endpoint}/smoke-bucket/missing.json`, { method: "PUT", body: json });
    assert.equal((await forward(missing)).status, 411);
    assert.deepEqual(server.snapshot(), []);

    const store = createS3R2BlobStoreV3({
      endpoint,
      bucket: "smoke-bucket",
      accessKeyId: "test",
      secretAccessKey: "test",
      fetchImpl: forward
    });
    await store.putJson("report.json", json);
    assert.equal(await store.getJson("report.json"), json);
    const pdf = new Uint8Array([0, 37, 80, 68, 70, 255, 0]).subarray(1, 6);
    await store.putBinary("report.pdf", pdf, "application/pdf");
    assert.deepEqual(await store.getBinary("report.pdf"), pdf);
  } finally {
    await server.close();
  }
});

test("Docker checks the exact permanent PDF before or after the remote write completes", async () => {
  const { startSmokeR2Server } = await helpers;
  const { assertSeededPdfCache } = await nativeImport<{
    assertSeededPdfCache(server: SmokeR2Server, id: string, bytes: Uint8Array): Promise<void>;
  }>(pathToFileURL(path.join(process.cwd(), "scripts", "smoke-docker.mjs")).href);
  const { reportId, reportDigest } = JSON.parse(readFileSync("public/v3/manifest.json", "utf8")).reports[0];
  const key = pdfBlobKeyV3(reportId, undefined, undefined, reportDigest);
  const pdf = Buffer.from([37, 80, 68, 70, 45, 0, 255]);
  const server = await startSmokeR2Server({ bucket: "smoke-bucket" });
  const endpoint = `http://${server.host}:${server.port}/smoke-bucket`;
  const put = async (name: string, body: Uint8Array<ArrayBuffer>) => {
    assert.equal((await fetch(`${endpoint}/${name}`, { method: "PUT", body })).status, 200);
  };
  try {
    const pending = assertSeededPdfCache(server, reportId, pdf);
    await put("unrelated.json", Buffer.from("{}"));
    await put(key, pdf);
    await pending;
    await assertSeededPdfCache(server, reportId, pdf);
    await assert.rejects(assertSeededPdfCache(server, reportId, Buffer.from("%PDF-")), /bytes differ/);
    await assert.rejects(assertSeededPdfCache(server, "missing", pdf), /seed manifest/);
    await put(pdfBlobKeyV3(reportId), pdf);
    await assert.rejects(assertSeededPdfCache(server, reportId, pdf), /additional PDF/);
  } finally {
    await server.close();
  }
});

test("Docker R2 waits for the requested object only and stops on cancellation", async () => {
  const { startSmokeR2Server } = await helpers;
  const server = await startSmokeR2Server({ bucket: "smoke-bucket" });
  const controller = new AbortController();
  try {
    const pending = server.waitForObject("right.pdf", controller.signal);
    const url = `http://${server.host}:${server.port}/smoke-bucket/wrong.pdf`;
    assert.equal((await fetch(url, { method: "PUT", body: "%PDF-" })).status, 200);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await assert.rejects(server.waitForObject("wrong.pdf", controller.signal), { name: "AbortError" });
  } finally {
    await server.close();
  }
});

test("Docker smoke R2 endpoint rejects an all-interface bind", async () => {
  const { startSmokeR2Server } = await helpers;
  await assert.rejects(
    startSmokeR2Server({ bucket: "smoke-bucket", host: "0.0.0.0" }),
    /requires one narrow IPv4 bind address/
  );
});

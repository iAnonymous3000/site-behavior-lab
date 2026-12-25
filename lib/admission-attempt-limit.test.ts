import { durableFixtureSql } from "./durable-sqlite-fixture";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import ts from "@typescript/typescript6";
import { Log, LogLevel, type Miniflare, Response as MiniflareResponse, type Request as MiniflareRequest } from "miniflare";
import { startTestWorker } from "../test-fixtures/miniflare";
import {
  ADMISSION_ATTEMPT_MAX_STORED_ROWS,
  chargeAdmissionAttempt,
  enforceAdmissionAttemptLimit,
  isAdmissionAttempt
} from "./admission-attempt-limit";
import type { DurableScanJobStoreSql } from "./durable-scan-job-store";
import { publicClientHash } from "./edge-scan-gate";

function database() {
  const db = new DatabaseSync(":memory:");
  let creates = 0;
  const sql: DurableScanJobStoreSql = durableFixtureSql(db, query => {
    if (/^\s*CREATE\b/.test(query)) creates += 1;
  });
  // The Durable Object's transactionSync: synchronous, and a throw rolls back.
  const transactionSync = <T>(operation: () => T): T => {
    db.exec("BEGIN");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  return { db, sql, transactionSync, creates: () => creates };
}
const client = (index: number) => index.toString(16).padStart(64, "0");
const afterCurrentJob = () => new Promise<void>((resolve) => setImmediate(resolve));

test("a schema created in a transaction that rolls back is created again by the next charge", async () => {
  const { db, sql, transactionSync } = database();
  try {
    assert.throws(
      () =>
        transactionSync(() => {
          assert.deepEqual(chargeAdmissionAttempt(sql, client(1), 1_000), { allowed: true });
          throw new Error("a later step of the admission failed");
        }),
      /a later step of the admission failed/
    );
    await afterCurrentJob();
    assert.equal(
      db.prepare("SELECT name FROM sqlite_master WHERE name = 'admission_attempts'").get(),
      undefined,
      "the rollback removed the table"
    );
    assert.deepEqual(transactionSync(() => chargeAdmissionAttempt(sql, client(1), 2_000)), { allowed: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admission_attempts").get()?.n, 1);
  } finally { db.close(); }
});

test("the schema is remembered only once its transaction has committed", async () => {
  const { db, sql, transactionSync, creates } = database();
  try {
    transactionSync(() => {
      chargeAdmissionAttempt(sql, client(1), 1_000);
      const before = creates();
      chargeAdmissionAttempt(sql, client(1), 1_001);
      assert.ok(creates() > before, "a second charge before the commit must still run the creates");
    });
    await afterCurrentJob();
    const before = creates();
    transactionSync(() => chargeAdmissionAttempt(sql, client(1), 1_002));
    assert.equal(creates() - before, 0, "a charge after the commit must skip the creates");
  } finally { db.close(); }
});

test("attempts obey a rolling ten-second ceiling across wall-clock boundaries", () => {
  const { db, sql } = database();
  try {
    for (let n = 0; n < 10; n++) assert.deepEqual(chargeAdmissionAttempt(sql, client(1), 9_999), { allowed: true });
    assert.deepEqual(chargeAdmissionAttempt(sql, client(1), 10_001), { allowed: false, retryAfterSeconds: 10 });
    assert.deepEqual(chargeAdmissionAttempt(sql, client(1), 19_998), { allowed: false, retryAfterSeconds: 1 });
    assert.deepEqual(chargeAdmissionAttempt(sql, client(1), 19_999), { allowed: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admission_attempts").get()?.n, 1);
  } finally { db.close(); }
});

test("rotating attacker identities never lock out legitimate clients and storage stays bounded", () => {
  const { db, sql } = database();
  try {
    // 200 distinct rotating IPs sending 10 attempts each (2,000 attempts in 1ms)
    // must NEVER deny service to an unrelated legitimate client.
    for (let ip = 0; ip < 200; ip++) {
      for (let attempt = 0; attempt < 10; attempt++) {
        assert.deepEqual(chargeAdmissionAttempt(sql, client(ip), 1_000), { allowed: true });
      }
      // Each individual abusive IP is still capped at 10 per 10s.
      assert.deepEqual(chargeAdmissionAttempt(sql, client(ip), 1_001), { allowed: false, retryAfterSeconds: 10 });
    }
    assert.deepEqual(chargeAdmissionAttempt(sql, client(999_999), 1_001), { allowed: true });

    // A massive rotating flood cannot grow SQLite storage past ADMISSION_ATTEMPT_MAX_STORED_ROWS.
    for (let ip = 1_000; ip < 1_000 + ADMISSION_ATTEMPT_MAX_STORED_ROWS + 500; ip++) {
      assert.deepEqual(chargeAdmissionAttempt(sql, client(ip), 1_500), { allowed: true });
    }
    assert.ok(
      Number(db.prepare("SELECT COUNT(*) AS n FROM admission_attempts").get()?.n) <= ADMISSION_ATTEMPT_MAX_STORED_ROWS
    );
  } finally { db.close(); }
});

test("SQL decisions agree with an independent per-client event-history oracle over interleaved clients and expiries", () => {
  const { db, sql } = database();
  const accepted: Array<{ at: number; who: number }> = [];
  let seed = 29;
  let now = 0;
  try {
    for (let n = 0; n < 5_000; n++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      now += seed % 71;
      const who = seed % 19;
      const liveForClient = accepted.filter((event) => event.who === who && event.at > now - 10_000);
      const expected = liveForClient.length < 10;
      const decision = chargeAdmissionAttempt(sql, client(who), now);
      assert.equal(decision.allowed, expected, `event ${n} at ${now}`);
      if (expected) accepted.push({ at: now, who });
      else if (!decision.allowed) assert.ok(decision.retryAfterSeconds >= 1 && decision.retryAfterSeconds <= 10);
    }
    assert.ok(
      Number(db.prepare("SELECT COUNT(*) AS n FROM admission_attempts").get()?.n) <= ADMISSION_ATTEMPT_MAX_STORED_ROWS
    );
  } finally { db.close(); }
});

test("a store failure refuses before body consumption, leaks no details, and preserves CORS", async () => {
  const request = new Request("https://scan.sitebehavior.org/api/scan", {
    method: "POST", body: "secret request body", headers: { origin: "https://sitebehavior.org" }
  });
  const response = await enforceAdmissionAttemptLimit(request, "https://sitebehavior.org", async () => {
    throw new Error("private storage failure");
  });
  assert.equal(response?.status, 503);
  assert.equal(response?.headers.get("retry-after"), "5");
  assert.equal(response?.headers.get("cache-control"), "no-store");
  assert.equal(response?.headers.get("access-control-allow-origin"), "https://sitebehavior.org");
  assert.equal(request.bodyUsed, false);
  assert.doesNotMatch(await response!.text(), /secret|private storage/);
});

test("a refused submission declares the quota cause and its wait", async () => {
  const refuse = async () => ({ allowed: false as const, retryAfterSeconds: 7 });
  const submit = await enforceAdmissionAttemptLimit(
    new Request("https://scanner.invalid/api/v3/scan", { method: "POST", body: "{}" }),
    undefined,
    refuse
  );
  assert.equal(submit?.status, 429);
  assert.equal(submit?.headers.get("retry-after"), "7");
  assert.deepEqual(await submit!.json(), {
    ok: false,
    error: "Too many scan admission requests. Try again shortly.",
    cause: "request-limit",
    retryAfterSeconds: 7
  });
});

test("only the provider client identity changes an attempt bucket", async () => {
  const hashes: string[] = [];
  const inputs: Record<string, string>[] = [
    { "x-forwarded-for": "1.2.3.4" },
    { "x-forwarded-for": "5.6.7.8", "x-real-ip": "8.8.8.8" },
    { "cf-connecting-ip": "1.2.3.4" }
  ];
  for (const headers of inputs) {
    await enforceAdmissionAttemptLimit(new Request("https://scanner.invalid/api/v3/scan", { method: "POST", headers }), undefined, async (hash) => {
      hashes.push(hash); return { allowed: true };
    });
  }
  assert.equal(hashes[0], hashes[1]);
  assert.notEqual(hashes[1], hashes[2]);
  assert.ok(hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash)));
});

test("every address of one IPv6 /64 spends the same attempt bucket", async () => {
  const hashFor = async (address: string) => {
    let seen = "";
    await enforceAdmissionAttemptLimit(
      new Request("https://scanner.invalid/api/v3/scan", { method: "POST", headers: { "cf-connecting-ip": address } }),
      undefined,
      async (hash) => { seen = hash; return { allowed: true }; }
    );
    return seen;
  };
  const first = await hashFor("2001:db8:aaaa:bbbb::1");
  assert.equal(await hashFor("2001:db8:aaaa:bbbb:ffff:ffff:ffff:ffff"), first);
  assert.notEqual(await hashFor("2001:db8:aaaa:bbbc::1"), first);
  assert.equal(await hashFor("::ffff:203.0.113.10"), await hashFor("203.0.113.10"));
  // The attempt budget and the scan quota name one client the same way.
  assert.equal(first, await publicClientHash(new Headers({ "cf-connecting-ip": "2001:db8:aaaa:bbbb::2" })));
});

test("both active submission routes count, including query variants, but polling and preflight do not", () => {
  for (const url of ["https://s.invalid/api/v3/scan", "https://s.invalid/api/v3/investigate?q=1"]) {
    assert.equal(isAdmissionAttempt("POST", new URL(url).pathname), true);
  }
  assert.equal(isAdmissionAttempt("GET", "/api/scan/admission"), false);
  assert.equal(isAdmissionAttempt("POST", "/api/scan"), false);
  assert.equal(isAdmissionAttempt("POST", "/api/%ZZ"), false);
  assert.equal(isAdmissionAttempt("OPTIONS", "/api/scan"), false);
  assert.equal(isAdmissionAttempt("GET", "/api/scan-jobs/id"), false);
});

test("the production Worker refuses concurrent malformed requests before container or Siteverify work", { timeout: 45_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-admission-runtime-"));
  let mf: Miniflare | undefined;
  try {
    execFileSync(process.execPath, [
      "node_modules/wrangler/bin/wrangler.js", "deploy", "test-fixtures/admission-attempt-runtime.test.ts",
      "--dry-run", "--outdir", dir, "--name", "admission-runtime", "--compatibility-date", "2026-06-19",
      "--compatibility-flags", "nodejs_compat"
    ], { cwd: process.cwd(), env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" }, stdio: "pipe" });
    mf = startTestWorker({
      modules: true, scriptPath: path.join(dir, "admission-attempt-runtime.test.js"), modulesRoot: dir,
      compatibilityDate: "2026-06-19", compatibilityFlags: ["nodejs_compat"],
      durableObjects: { SCANNER: { className: "AdmissionAttemptHarness", useSQLite: true } },
      durableObjectsPersist: false, log: new Log(LogLevel.ERROR)
    });
    // Warm only the runtime with an edge-only OPTIONS request; it must not
    // consume one of the ten attempts or invoke a nonexistent container.
    assert.equal((await mf.dispatchFetch("https://scanner.invalid/api/v3/scan", { method: "OPTIONS" })).status, 204);
    // Even an old deployment flag must not reactivate admission. The v3
    // requests below must still have all ten attempts after these requests.
    const jobPath = "/api/scans/20260101-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    for (const flag of ["0", "1", "misconfigured"]) {
      for (const [method, retiredPath, body] of [
        ["POST", "/api/scan", "{}"],
        ["POST", "/%61pi/scan/?retry=1", '{"inspect":true}'],
        ["POST", "/api/scan", '{"check":true}'],
        ["GET", "/api/scan/admission"],
        ["GET", jobPath],
        ["DELETE", jobPath],
        ["HEAD", jobPath],
        ["GET", jobPath + "/restart-evidence"],
        ["POST", jobPath + "/restart-runtime"],
        ["GET", jobPath.replace("/scans/", "/%73cans/") + "/restart-%65vidence/"],
        ["POST", jobPath.replace("/api/", "/%61pi/") + "/restart-%72untime/?retry=1"],
        ["PATCH", "/api/scans/"],
        ["OPTIONS", jobPath],
        ["OPTIONS", "/api/scan"]
      ] as const) {
        const retired = await mf.dispatchFetch(`https://scanner.invalid${retiredPath}`, {
          method,
          body,
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": "203.0.113.10",
            "x-harness-durable-jobs": flag,
            origin: "https://sitebehavior.org"
          }
        });
        assert.equal(retired.status, method === "OPTIONS" ? 204 : 410, `${method} ${retiredPath}, flag ${flag}`);
        assert.equal(retired.headers.get("access-control-allow-origin"), "https://sitebehavior.org");
        if (method === "HEAD" || method === "OPTIONS") {
          assert.equal(await retired.text(), "");
          continue;
        }
        assert.equal(retired.headers.get("cache-control"), "no-store");
        assert.equal(retired.headers.get("x-content-type-options"), "nosniff");
        assert.deepEqual(await retired.json(), {
          ok: false,
          error: "The legacy v1/v2 scan endpoint has been retired. Submit scans to POST /api/v3/scan.",
          migration: "/api/v3/scan",
          cause: "feature-unavailable"
        });
      }
    }
    // Non-JSON Content-Type is refused with 415 before spending any admission attempt.
    const nonJson = await mf.dispatchFetch("https://scanner.invalid/api/v3/scan", {
      method: "POST",
      body: "plain text",
      headers: { "content-type": "text/plain", "cf-connecting-ip": "203.0.113.10" }
    });
    assert.equal(nonJson.status, 415);
    await nonJson.text();
    // Read each body as its answer arrives: Miniflare wraps undici's response,
    // and a collection of the dropped original cancels a body read later.
    const responses = await Promise.all(Array.from({ length: 40 }, () =>
      mf!.dispatchFetch("https://scanner.invalid/api/v3/scan", {
        method: "POST",
        body: "invalid JSON",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.10" }
      }).then(async (response) => ({
        status: response.status,
        retryAfter: response.headers.get("retry-after"),
        text: await response.text()
      }))
    ));
    assert.equal(responses.filter((response) => response.status === 429).length, 30);
    assert.equal(responses.filter((response) => response.status === 400).length, 10);
    for (const response of responses) {
      if (response.status === 429) assert.match(response.retryAfter ?? "", /^(?:[1-9]|10)$/);
    }
    const workerSource = await readFile("cloudflare/container-worker.ts", "utf8");
    assert.match(workerSource, /chargeAdmissionAttempt\(input: \{ clientHash: string \}\)[\s\S]*?transactionSync\(\(\) =>\s*chargeAdmissionAttemptInStore/);
  } finally {
    await mf?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the production Worker admits a scan once per client, and Cloudflare's address alone names the client", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sbl-scan-admission-path-"));
  const siteverifyAddresses: Array<string | null> = [];
  let mf: Miniflare | undefined;
  try {
    execFileSync(process.execPath, [
      "node_modules/wrangler/bin/wrangler.js", "deploy", "test-fixtures/scan-admission-path-runtime.test.ts",
      "--dry-run", "--outdir", dir, "--name", "scan-admission-path", "--compatibility-date", "2026-06-19",
      "--compatibility-flags", "nodejs_compat"
    ], { cwd: process.cwd(), env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" }, stdio: "pipe" });
    const settings = await Promise.all(["wrangler.container.jsonc", "wrangler.container.staging.jsonc",
      "wrangler.container.watch-staging.jsonc"].map(async file => {
      const config = ts.parseConfigFileTextToJson(file, await readFile(file, "utf8")).config;
      return { compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags };
    }));
    for (const config of settings.slice(1)) assert.deepEqual(config, settings[0]);
    mf = startTestWorker({
      modules: true, scriptPath: path.join(dir, "scan-admission-path-runtime.test.js"), modulesRoot: dir,
      ...settings[0],
      durableObjects: { SCANNER: { className: "ScanAdmissionPathHarness", useSQLite: true } },
      durableObjectsPersist: false, log: new Log(LogLevel.ERROR),
      // Siteverify lands here, never on the network, and accepts every token.
      outboundService: async (request: MiniflareRequest) => {
        siteverifyAddresses.push(new URLSearchParams(await request.text()).get("remoteip"));
        return new MiniflareResponse(JSON.stringify({ success: true, hostname: "sitebehavior.org" }), {
          headers: { "content-type": "application/json" }
        });
      }
    });
    let token = 0;
    const scan = (headers: Record<string, string>, solved = true) =>
      mf!.dispatchFetch("https://scanner.invalid/api/v3/scan", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ url: "https://example.org/", ...(solved ? { turnstileToken: `token-${(token += 1)}` } : {}) })
      });
    const state = async () =>
      (await (await mf!.dispatchFetch("https://scanner.invalid/__harness/state")).json()) as {
        forwarded: Array<{ path: string; forwardedFor: string | null; realIp: string | null }>;
        clientMinuteCharges: number[];
      };
    // The quota is a fixed minute window; start where every request below
    // lands in one window.
    const untilNextMinute = 60_000 - (Date.now() % 60_000);
    if (untilNextMinute < 20_000) await new Promise((resolve) => setTimeout(resolve, untilNextMinute + 100));

    for (const resource of ["/api/v3/reports/bad", "/v3/reports/bad", "/%61pi/v3/reports/x/pdf"]) {
      const response = await mf!.dispatchFetch("https://scanner.invalid" + resource);
      assert.equal(response.status, 400);
      assert.equal((await response.json() as { error: string }).error, "Invalid report address.");
    }
    // A scan with no solved challenge is refused before Siteverify, the quota
    // and the container.
    const subscriber = (host: number) => `2001:db8:aaaa:bbbb::${host.toString(16)}`;
    const unsolved = await scan({ "cf-connecting-ip": subscriber(1) }, false);
    assert.equal(unsolved.status, 400);
    assert.equal(((await unsolved.json()) as { error: string }).error, "Turnstile verification is required.");
    assert.deepEqual(await state(), { forwarded: [], clientMinuteCharges: [] });
    assert.deepEqual(siteverifyAddresses, []);

    // Retired POST /api/scan is refused with 410 Gone before Siteverify, quota,
    // and container forwarding.
    const retired = await mf!.dispatchFetch("https://scanner.invalid/api/scan", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": subscriber(1) },
      body: JSON.stringify({ url: "https://example.org/", turnstileToken: "unused" })
    });
    assert.equal(retired.status, 410);
    assert.equal(((await retired.json()) as { migration?: string }).migration, "/api/v3/scan");
    assert.deepEqual(await state(), { forwarded: [], clientMinuteCharges: [] });
    assert.deepEqual(siteverifyAddresses, []);

    // One admitted scan is charged once and forwarded once. The container is
    // handed Cloudflare's address as the only X-Forwarded-For entry, whatever
    // forwarding headers the caller sent, and Siteverify the full address.
    const admitted = await scan({
      "cf-connecting-ip": subscriber(1),
      "x-forwarded-for": "198.51.100.1, 198.51.100.2",
      "x-real-ip": "198.51.100.3"
    });
    assert.equal(admitted.status, 200);
    await admitted.text();
    assert.deepEqual(await state(), {
      forwarded: [{ path: "/api/v3/scan", forwardedFor: subscriber(1), realIp: subscriber(1) }],
      clientMinuteCharges: [1]
    });
    assert.deepEqual(siteverifyAddresses, [subscriber(1)]);

    // Every address of that /64 is the same client: five more scans spend its
    // six a minute, and a seventh from yet another of its addresses is refused.
    for (let host = 2; host <= 6; host += 1) {
      const next = await scan({ "cf-connecting-ip": subscriber(host) });
      assert.equal(next.status, 200, `scan ${host} of the subscriber`);
      await next.text();
    }
    const seventh = await scan({ "cf-connecting-ip": subscriber(7) });
    assert.equal(seventh.status, 429);
    assert.equal(((await seventh.json()) as { cause?: string }).cause, "request-limit");
    assert.equal(siteverifyAddresses.length, 6, "an already exhausted quota preserves the one-use challenge");
    assert.ok(Number(seventh.headers.get("retry-after")) > 0);
    // The neighbouring /64 is another client with its own allowance.
    const neighbour = await scan({ "cf-connecting-ip": "2001:db8:aaaa:bbbc::1" });
    assert.equal(neighbour.status, 200);
    await neighbour.text();
    assert.deepEqual((await state()).clientMinuteCharges, [1, 6]);

    // A request that carries no Cloudflare address shares one bucket with every
    // other such request: a caller header cannot choose a fresh one.
    const unnamed: number[] = [];
    for (let index = 0; index < 7; index += 1) {
      const response = await scan({
        "x-harness-no-client-address": "1",
        "x-real-ip": `198.51.100.${index}`,
        "x-forwarded-for": `203.0.113.${index}`
      });
      unnamed.push(response.status);
      await response.text();
    }
    assert.deepEqual(unnamed, [200, 200, 200, 200, 200, 200, 429]);
    const final = await state();
    assert.deepEqual(final.clientMinuteCharges, [1, 6, 6]);
    assert.equal(final.forwarded.length, 13);
    assert.ok(final.forwarded.slice(7).every((entry) => entry.forwardedFor === null && entry.realIp === null));

    // A real HTTP disconnect must reach the waiting container object, even
    // after the Worker has consumed and reconstructed the submission body.
    // A rejected fetch alone cannot prove a disconnect. Reset the socket
    // and require both the client error and the container's abort signal.
    const body = JSON.stringify({ url: "https://example.org/" });
    const client = httpRequest(new URL("/api/v3/scan", await mf.ready), {
      method: "POST", agent: false,
      headers: {
        "content-type": "application/json", "content-length": Buffer.byteLength(body),
        "x-harness-wait-for-abort": "1", "x-harness-operator-key": "1",
        authorization: "Bearer harness-operator-key-0123456789abcdef"
      }
    });
    const outcome = new Promise<number | string | undefined>(resolve => {
      client.once("response", response => {
        response.resume();
        resolve(response.statusCode);
      });
      client.once("error", (error: NodeJS.ErrnoException) => resolve(error.code));
    });
    client.end(body);
    const waitForState = async (wanted: string) => {
      let value: unknown;
      const until = Date.now() + (wanted === "pending" ? 5_000 : 20_000);
      while (Date.now() < until) {
        value = await (await mf!.dispatchFetch("https://scanner.invalid/__harness/cancellation")).json();
        if (value === wanted) return;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      assert.fail(`Expected container to be ${wanted}, got ${value}`);
    };
    try {
      await waitForState("pending");
    } finally {
      if (client.socket) client.socket.resetAndDestroy();
      else client.destroy();
    }
    assert.equal(await outcome, "ECONNRESET");
    await waitForState("aborted");
  } finally {
    await mf?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("overflow evicts only the earliest singleton, even after a prefix of busy clients", () => {
  for (const busy of [0, 500]) {
    const { db, sql } = database();
    try {
      chargeAdmissionAttempt(sql, client(0), 1_000);
      const insert = db.prepare("INSERT INTO admission_attempts(client_hash, charged_at) VALUES (?, ?)");
      const cap = ADMISSION_ATTEMPT_MAX_STORED_ROWS;
      for (let i = 1; i < cap; i++) {
        insert.run(client(i < busy * 10 ? Math.floor(i / 10) : i), 1_000);
      }
      assert.deepEqual(chargeAdmissionAttempt(sql, client(cap + 1), 1_001), { allowed: true });
      const rows = db.prepare("SELECT id FROM admission_attempts ORDER BY id").all();
      assert.deepEqual(rows.map(row => row.id), Array.from({ length: cap }, (_, i) => i + (busy ? 1 : 2)));
      if (busy) assert.deepEqual(chargeAdmissionAttempt(sql, client(0), 1_001), { allowed: false, retryAfterSeconds: 10 });
    } finally { db.close(); }
  }
});

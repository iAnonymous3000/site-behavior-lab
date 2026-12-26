import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

test("the encrypted-watch canary proves open-scan coexistence and keeps an actual no-request window", async () => {
  const source = await readFile(
    path.join(process.cwd(), "scripts/smoke-encrypted-watches.mjs"),
    "utf8"
  );
  assert.match(source, /I_ACKNOWLEDGE_THIS_CREATES_A_LIVE_SCHEDULED_RESCAN/);
  assert.match(source, /I_ACKNOWLEDGE_THIS_IS_AN_OPEN_TURNSTILE_STAGING_DEPLOYMENT/);
  assert.match(source, /normalizedHostname\(baseUrl\) === "scan\.sitebehavior\.org"/);
  assert.match(
    source,
    /health\.authenticated !== false \|\| health\.openAccess !== true \|\| health\.turnstile !== true/
  );
  assert.match(source, /watches\.readiness !== "ready"/);
  assert.match(source, /watches\.creationAuthorization !== "operator"/);
  assert.match(source, /health\.capabilities\?\.scheduledRescans !== false/);
  assert.match(source, /health\.deployment !== expectedDeployment/);
  assert.match(source, /const clientCredential = mintClientCredential\(\)/);
  assert.match(source, /ENCRYPTED_WATCH_SMOKE_WATCH_ACCESS_TOKEN/);
  assert.match(source, /ENCRYPTED_WATCH_SMOKE_TURNSTILE_TOKEN/);
  assert.match(source, /headers: creationHeaders\(clientCredential\.capability/);
  assert.match(source, /x-site-behavior-lab-watch-access-token/);
  assert.doesNotMatch(source, /ENCRYPTED_WATCH_SMOKE_ACCESS_TOKEN/);
  assert.match(source, /site-behavior-lab\/encrypted-watch\/id\/v1/);
  assert.match(source, /randomBytes\(32\)/);

  const waitStart = source.indexOf("await sleep(noRequestMs);");
  const firstStatus = source.indexOf("const initialStatusResponse = await guardedFetch", waitStart);
  assert.ok(waitStart > 0 && firstStatus > waitStart);
  const blindWindow = source.slice(waitStart, firstStatus);
  assert.doesNotMatch(blindWindow, /guardedFetch|\bfetch\(|readAttestedStagingHealth|readJson/);
});

test("the canary validates secret-free loggable URLs and one bounded status read", async () => {
  const source = await readFile(
    path.join(process.cwd(), "scripts/smoke-encrypted-watches.mjs"),
    "utf8"
  );
  assert.match(source, /assertLoggableUrl\(new URL\(creation\.statusPath/);
  assert.match(source, /assertLoggableUrl\(new URL\(initialRun\.statusPath/);
  assert.match(source, /url\.search \|\| url\.hash/);
  assert.match(source, /raw\.includes\(secret\) \|\| decoded\.includes\(secret\)/);
  assert.match(source, /JSON\.stringify\(watchStatusPayload\)\.includes\(creation\.capability\)/);
  assert.match(source, /JSON\.stringify\(watchStatusPayload\)\.includes\(targetUrl\)/);
  assert.match(source, /the canary deliberately does not poll/i);
  assert.match(source, /const retryDelays = \[0, 1_000, 5_000, 15_000\]/);
  assert.match(source, /response\.status === 404/);
  assert.match(source, /cleanup could not be confirmed after four bounded attempts/i);
  assert.doesNotMatch(source, /retained in-memory capability/);
});

test("package.json exposes the gated encrypted-watch smoke command", async () => {
  const packageJson = JSON.parse(await readFile(path.join(process.cwd(), "package.json"), "utf8")) as {
    scripts?: Record<string, unknown>;
  };
  assert.equal(
    packageJson.scripts?.["test:smoke:encrypted-watches"],
    "node scripts/smoke-encrypted-watches.mjs"
  );
});

test("a non-JSON watch response reports the HTTP status without any body or credential", () => {
  const result = spawnSync(process.execPath, [
    // Node prints the checkout path in this loader warning. On macOS a
    // temporary checkout lives under /private, also our body leak sentinel.
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--input-type=module", "-e", `
    globalThis.fetch = async () => new Response("private fixture body", { status: 503 });
    await import("./scripts/smoke-encrypted-watches.mjs");
  `], {
    encoding: "utf8",
    env: {
      ENCRYPTED_WATCH_SMOKE_BASE_URL: "http://127.0.0.1:1234",
      ENCRYPTED_WATCH_SMOKE_WATCH_ACCESS_TOKEN: "fixture-only".repeat(4),
      ENCRYPTED_WATCH_SMOKE_TURNSTILE_TOKEN: "fixture-turnstile",
      ENCRYPTED_WATCH_SMOKE_TARGET_URL: "https://fixture.invalid/",
      ENCRYPTED_WATCH_SMOKE_EXPECTED_SHA: "a".repeat(40),
      ENCRYPTED_WATCH_SMOKE_NO_REQUEST_MS: "1",
      ENCRYPTED_WATCH_SMOKE_CONFIRM: "I_ACKNOWLEDGE_THIS_CREATES_A_LIVE_SCHEDULED_RESCAN",
      ENCRYPTED_WATCH_SMOKE_STAGING_CONFIRM: "I_ACKNOWLEDGE_THIS_IS_AN_OPEN_TURNSTILE_STAGING_DEPLOYMENT"
    }
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /api\/health returned HTTP 503 with non-JSON content/);
  assert.doesNotMatch(result.stderr + result.stdout, /fixture|private/);
});

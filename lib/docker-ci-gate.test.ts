import assert from "node:assert/strict";
import { requireIndex } from "./source-markers";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { test } from "node:test";

const root = process.cwd();

test("CI requires the deployable Docker image and public-v2/R2 smoke before promotion", () => {
  const workflow = readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8");
  const dockerJob = workflow.slice(requireIndex(workflow, "\n  docker:"), requireIndex(workflow, "\n  attest:"));
  const promoteJob = workflow.slice(requireIndex(workflow, "\n  promote:"));

  const smoke = dockerJob.slice(requireIndex(dockerJob, "      - name: Smoke deployable Docker image"))
    .split("\n      - ", 1)[0];
  assert.match(smoke, /^        run: npm run test:smoke:docker$/m);
  assert.match(smoke, /^          DOCKER_SMOKE_PUBLIC_R2: "1"$/m);
  assert.match(smoke, /^          DOCKER_SMOKE_SKIP_BUILD: "1"$/m);
  assert.doesNotMatch(smoke, /^\s*(?:if|continue-on-error):/m);
  assert.match(promoteJob, /needs:\n(?:\s+- [^\n]+\n)*\s+- docker\n/);
});

test("promotion fallback can repair a failed direct promotion but rechecks every CI gate", () => {
  const workflow = readFileSync(path.join(root, ".github", "workflows", "promote-production.yml"), "utf8");

  assert.match(workflow, /workflow_run\.conclusion == 'success' \|\| github\.event\.workflow_run\.conclusion == 'failure'/);
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /CI_RUN_ATTEMPT: \$\{\{ github\.event\.workflow_run\.run_attempt \}\}/);
  assert.match(workflow, /node scripts\/verify-required-ci-jobs\.mjs "\$RUNNER_TEMP\/ci-jobs\.json"/);
});

test("both promotion paths reserve production writes for one dedicated App through mutually exclusive client-ID or App-ID inputs", () => {
  const ci = readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8");
  const direct = ci.slice(requireIndex(ci, "\n  promote:"));
  const fallback = readFileSync(path.join(root, ".github", "workflows", "promote-production.yml"), "utf8");
  const directCheckout = direct.slice(
    requireIndex(direct, "- name: Checkout main history"),
    requireIndex(direct, "- name: Mint promotion App token")
  );
  const fallbackCheckout = fallback.slice(
    requireIndex(fallback, "- name: Checkout main history"),
    requireIndex(fallback, "- name: Confirm every CI test gate passed")
  );
  const fallbackPush = fallback.slice(requireIndex(fallback, "- name: Fast-forward production to the tested SHA"));

  for (const workflow of [direct, fallback]) {
    const tokenMints = workflow.match(
      /actions\/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc/g
    );
    assert.equal(tokenMints?.length, 2, "each promotion path must carry both exclusive App-token inputs");
    assert.match(workflow, /client-id: \$\{\{ vars\.PROMOTION_APP_CLIENT_ID \}\}/);
    assert.match(workflow, /app-id: \$\{\{ vars\.PROMOTION_APP_ID \}\}/);
    assert.match(workflow, /if: \$\{\{ vars\.PROMOTION_APP_CLIENT_ID \}\}/);
    assert.match(workflow, /if: \$\{\{ !vars\.PROMOTION_APP_CLIENT_ID \}\}/);
    assert.match(workflow, /private-key: \$\{\{ secrets\.PROMOTION_APP_PRIVATE_KEY \}\}/);
    assert.match(workflow, /permission-contents: write/);
    assert.match(
      workflow,
      /APP_TOKEN: \$\{\{ steps\.promotion_app_token_client\.outputs\.token \|\| steps\.promotion_app_token\.outputs\.token \}\}/
    );
    assert.match(workflow, /Promotion push authenticates as the dedicated promotion App/);
    assert.match(
      workflow,
      /auth_header="AUTHORIZATION: basic \$\(printf 'x-access-token:%s' "\$\{APP_TOKEN\}" \| base64 \| tr -d '\\n'\)"/
    );
    assert.match(workflow, /git -c http\.extraheader="\$\{auth_header\}" push origin/);
    assert.doesNotMatch(workflow, /FALLBACK_TOKEN|falling back to the workflow token/);
  }

  assert.match(direct, /permissions:\n\s+contents: read/);
  assert.doesNotMatch(direct, /^\s+contents: write$/m);
  assert.equal(direct.match(/\$\{\{ github\.token \}\}/g)?.length, 1);
  assert.match(direct, /Confirm every CI test gate passed\n\s+env:\n\s+GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.doesNotMatch(direct.slice(requireIndex(direct, "- name: Mint promotion App token")), /\$\{\{ github\.token \}\}/);
  assert.match(fallback, /permissions:\n\s+contents: read\n(?:\s+#[^\n]*\n)*\s+actions: read/);
  assert.doesNotMatch(fallback, /^\s+contents: write$/m);
  assert.doesNotMatch(fallbackPush, /\$\{\{ github\.token \}\}/);
  assert.match(directCheckout, /persist-credentials: false/);
  assert.match(fallbackCheckout, /persist-credentials: false/);
});

test("Docker smoke proves filesystem and public v3/R2 bundles plus historical printable PDF export", () => {
  const smoke = readFileSync(path.join(root, "scripts", "smoke-docker.mjs"), "utf8");
  const seccomp = JSON.parse(
    readFileSync(path.join(root, "scripts", "playwright-seccomp-profile.json"), "utf8")
  ) as { defaultAction?: string; syscalls?: Array<{ names?: string[]; action?: string }> };

  assert.ok(requireIndex(smoke, "await assertInvestigationLauncher(scanner.baseUrl, token)") >
    requireIndex(smoke, "await assertV3RuntimeEndpoints(scanner.baseUrl, smokeR2)"));
  assert.match(smoke, /await runFilesystemImageSmoke\(\)/);
  assert.match(smoke, /"--init"/);
  assert.match(smoke, /"--ipc=host"/);
  assert.match(smoke, /`seccomp=\$\{seccompProfile\}`/);
  assert.doesNotMatch(smoke, /seccomp=unconfined|chromiumSandbox: false/);
  assert.equal(seccomp.defaultAction, "SCMP_ACT_ERRNO");
  const userNamespaceRule = seccomp.syscalls?.find(
    (entry) => entry.action === "SCMP_ACT_ALLOW" && ["clone", "setns", "unshare"].every((name) => entry.names?.includes(name))
  );
  assert.ok(userNamespaceRule, "Chromium sandbox user-namespace syscalls must remain explicitly allowed");
  assert.match(smoke, /SITE_BEHAVIOR_LAB_PUBLIC_R2_REPORTS=1/);
  assert.match(smoke, /SITE_BEHAVIOR_LAB_REPORT_STORE_BACKEND=r2/);
  assert.match(smoke, /scripts\/smoke-deployed-scanner\.mjs/);
  assert.match(smoke, /v3\\\/reports\\\//);
  assert.ok(smoke.includes("await assertSeededPdfCache(r2Fixture, reportId, pdfBytes)"));
  assert.match(smoke, /report\.schemaVersion !== 3 \|\| savedReportRetainsScreenshot\(report\)/);
  assert.match(smoke, /startSmokeR2Server\(\{ bucket, host: await dockerR2BindHost\(\) \}\)/);
  assert.match(smoke, /const expectedRequestRows = historicalReportExpectedRequestRows\(report\)/);
  assert.match(smoke, /const renderedRows = renderedRequestRowCount\(html\)/);
  assert.match(smoke, /renderedRows !== expectedRequestRows/);
  assert.doesNotMatch(smoke, /renderedRows < 2/);

  const r2SmokeServer = readFileSync(path.join(root, "scripts", "smoke-r2-server.mjs"), "utf8");
  assert.match(r2SmokeServer, /host = "127\.0\.0\.1"/);
  assert.doesNotMatch(r2SmokeServer, /server\.listen\(0, "0\.0\.0\.0"/);

  const deployedSmoke = readFileSync(path.join(root, "scripts", "smoke-deployed-scanner.mjs"), "utf8");
  // The promote gate must not hard-depend on ONE third party: an ordered
  // candidate list lets a single target's outage or bot wall fall through to
  // an independent target, while an all-candidates failure stays red.
  assert.match(deployedSmoke, /\/api\/v3\/scan/);
  assert.match(deployedSmoke, /"https:\/\/www\.iana\.org\/ https:\/\/www\.w3\.org\/"/);
  assert.match(deployedSmoke, /shieldsUrlCandidates/);
  assert.match(deployedSmoke, /tolerateScanFailure: true/);
  assert.match(deployedSmoke, /failed on every candidate target/);
  assert.doesNotMatch(deployedSmoke, /SMOKE_SHIELDS_URL=https:\/\/sitebehavior\.org/);
  assert.doesNotMatch(deployedSmoke, /SMOKE_SHIELDS_URL=https:\/\/example\.com/);
});

test("only eligible promotion jobs queue, and both verify a single attempt before minting", () => {
  const read = (file: string) => readFileSync(path.join(root, ".github", "workflows", file + ".yml"), "utf8");
  const fallback = read("promote-production");
  assert.doesNotMatch(fallback, /^concurrency:/m);
  assert.match(fallback, /workflow_run:\n    branches: \[main\]/);
  assert.doesNotMatch(fallback, /conclusion == 'cancelled'/);
  const direct = read("ci");
  for (const source of [direct, fallback]) {
    const job = source.slice(requireIndex(source, "\n  promote:"));
    assert.match(job, /^    timeout-minutes: 10$/m);
    assert.match(job, /    concurrency:\n      group: promote-production\n      cancel-in-progress: false\n      queue: max/);
    const beforeMint = job.slice(0, requireIndex(job, "actions/create-github-app-token@"));
    assert.match(source === direct ? beforeMint : fallback.slice(0, fallback.indexOf("\njobs:")), /actions: read/);
    assert.match(beforeMint, /actions\/runs\/\$\{CI_RUN_ID\}\/attempts\/\$\{CI_RUN_ATTEMPT\}\/jobs\?per_page=100/);
    assert.match(beforeMint, /node scripts\/verify-required-ci-jobs\.mjs/);
  }
  const seed = read("seed-v3-corpus");
  for (const name of ["seed-v3-corpus", "propose-update"]) {
    const job = seed.slice(requireIndex(seed, "\n  " + name + ":") + 1).split(/\n  [\w-]+:/)[0];
    assert.match(job, /^    timeout-minutes: [1-9]\d?0$/m);
  }
});

test("the bundled launcher must return a verified capture, then release the response stream", async () => {
  const load = new Function("url", "return import(url)");
  const { assertInvestigationLauncher } = await load(pathToFileURL(path.join(root, "scripts/smoke-docker.mjs")).href) as {
    assertInvestigationLauncher(baseUrl: string, token: string, fetchImpl: typeof fetch): Promise<void>;
  };
  const { responseFixture } = await load(
    pathToFileURL(path.join(root, "scripts/smoke-online-investigation.mjs")).href
  ) as { responseFixture(intent: unknown): string };
  const base = "http://127.0.0.1:3322";
  for (const scenario of ["valid", "broken chain", "different run", "progress only", "status", "wrong type"]) {
    let cancelled = false;
    const launch = assertInvestigationLauncher(base, "test-only", async (url, options) => {
      assert.equal(url, base + "/api/v3/investigate");
      assert.equal(options?.method, "POST");
      assert.equal(options?.redirect, "error");
      assert.equal(new Headers(options?.headers).get("x-site-behavior-lab-access-token"), "test-only");
      const { requestId, ...intent } = JSON.parse(String(options?.body));
      assert.match(requestId, /^[a-f0-9]{32}$/);
      assert.deepEqual(intent, { version: "sbl-online/10", origin: "https://sitebehavior.org",
        authorized: true, choices: false, markers: false, repeat: false });
      const frames = responseFixture({ ...intent, requestId: scenario === "different run" ? "b".repeat(32) : requestId }).split("\n");
      if (scenario === "broken chain") frames[2] = frames[2].replace('"status":403', '"status":404');
      const data = Buffer.from(frames.slice(0, scenario === "progress only" ? 2 : 3).join("\n") + "\n");
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(data.subarray(0, 50));
          controller.enqueue(data.subarray(50));
          if (scenario !== "valid") controller.close();
        },
        cancel() { cancelled = true; }
      });
      return new Response(body, { status: scenario === "status" ? 503 : 200, headers: {
        "content-type": scenario === "wrong type" ? "text/html" : "application/x-ndjson; charset=utf-8"
      } });
    });
    if (scenario === "valid") {
      await launch;
      assert.ok(cancelled);
    } else await assert.rejects(launch, scenario);
  }
  await assert.rejects(assertInvestigationLauncher("https://fixture.invalid", "test", async () => assert.fail()), /local scanner/);
});

test("Docker smoke keeps startup diagnostics and reaps detached containers even on interruption", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "sbl-smoke-cli-"));
  try {
    const binary = path.join(tmp, "docker");
    const preload = path.join(tmp, "health.mjs");
    const id = "a".repeat(64);
    writeFileSync(binary, `#!/usr/bin/env node
const args = process.argv.slice(2);
require("node:fs").appendFileSync(process.env.INVOCATIONS, JSON.stringify(args) + "\\n");
if (args[0] === "run") console.log("${id}");
if (args[0] === "logs") console.error("diagnostic " + process.env.DOCKER_SMOKE_SCAN_ACCESS_TOKEN);
`, { mode: 0o700 });
    writeFileSync(preload, `
globalThis.fetch = async () => {
  if (process.env.INTERRUPT) {
    process.kill(process.pid, process.env.INTERRUPT);
    return new Promise(resolve => setTimeout(resolve, 12000));
  }
  const now = Date.now;
  Date.now = () => now() + 100_000;
  return Response.json({ ok: false }, { status: 503 });
};`);
    for (const [signal, expected] of [["", 1], ["SIGINT", 130], ["SIGTERM", 143]] as const) {
      const invocations = path.join(tmp, signal + ".jsonl");
      const result = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, "scripts/smoke-docker.mjs"], {
        cwd: root, encoding: "utf8", timeout: 20_000, env: {
          ...process.env, DOCKER_BIN: binary, DOCKER_SMOKE_SKIP_BUILD: "1", DOCKER_SMOKE_PUBLIC_R2: "0",
          DOCKER_SMOKE_SCAN_ACCESS_TOKEN: "private-marker", INVOCATIONS: invocations, INTERRUPT: signal
        }
      });
      assert.equal(result.status, expected, String(result.error ?? result.stderr));
      assert.match(result.stdout, /SKIP.*DOCKER_SMOKE_PUBLIC_R2=1/);
      assert.doesNotMatch(result.stderr, /private-marker/);
      const calls = readFileSync(invocations, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
      assert.deepEqual(calls.map(call => call[0]), signal ? ["version", "run", "rm"] : ["version", "run", "logs", "rm"]);
      assert.ok(!calls[1].includes("--rm"));
      assert.deepEqual(calls.at(-1), ["rm", "-f", id]);
      if (!signal) {
        assert.match(result.stderr, /diagnostic \[redacted\]/);
        assert.match(result.stderr, /health returned 503[\s\S]*at waitForHealth/);
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("app smoke uses only the project site and stops on failures or challenges", async () => {
  type Result = { response: { status: number }; value: unknown };
  const { selectSmokeTarget, assertLoaded } = await new Function("url", "return import(url)")(
    pathToFileURL(path.join(root, "scripts/smoke-test.mjs")).href
  ) as { assertLoaded(report: unknown, count: number): void; selectSmokeTarget(submit: (body: string) => Promise<Result>): Promise<{ target: string }> };
  const result = (status: number, loadOutcome?: string): Result => ({
    response: { status }, value: { ok: status === 200, report: { schemaVersion: 3, leadArm: { loadOutcome } } }
  });
  const loaded = { loadOutcome: "ok", httpStatus: 200 };
  const pair = (arm: object) => ({ leadArm: loaded, comparisonArms: [arm] });
  assertLoaded(pair(loaded), 2);
  assert.throws(() => assertLoaded({ leadArm: loaded }, 2), /did not load/);
  assert.throws(() => assertLoaded(pair(loaded), 1), /did not load/);
  assert.throws(() => assertLoaded(pair({ ...loaded, loadOutcome: "bot-wall" }), 2), /did not load/);
  assert.throws(() => assertLoaded(pair({ ...loaded, httpStatus: 403 }), 2), /did not load/);
  const good = result(200, "ok");
  const run = (...queue: Result[]) => {
    const urls: string[] = [];
    const selected = selectSmokeTarget(async body => {
      const url = new URL(JSON.parse(body).url);
      assert.equal(url.searchParams.get("token"), "smoke-secret");
      urls.push(url.origin);
      return queue.shift() ?? assert.fail("unexpected retry");
    });
    return { selected, urls };
  };
  const first = run(good);
  assert.equal((await first.selected).target, "https://sitebehavior.org/");
  assert.deepEqual(first.urls, ["https://sitebehavior.org"]);
  for (const failure of [result(502), result(504), result(200, "bot-wall"), result(200, "timeout"), result(200, "navigation-error")]) {
    const stopped = run(failure, good);
    await assert.rejects(stopped.selected, /invalid response|did not load/);
    assert.deepEqual(stopped.urls, ["https://sitebehavior.org"]);
  }
  for (const failure of [result(200), result(200, "invented"), result(403), result(429), result(503),
    { response: { status: 504 }, value: { error: "smoke-secret" } }]) {
    const hard = run(failure, good);
    await assert.rejects(hard.selected, /invalid response|private URL/);
    assert.equal(hard.urls.length, 1);
  }
});

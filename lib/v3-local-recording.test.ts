import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { makeSyntheticArmV3, makeSyntheticReportV3 } from "./v3-test-fixtures";
import { runSblCli } from "./v3/cli";
import { LocalScriptRecorder } from "./v3/cli/record";
import { openInspectionFile } from "./v3/inspect";
import { LOCAL_RECORDING } from "./v3/local-recording";
import { scanSiteV3 } from "./v3/scanner";

test("a local recording links observed scripts to this visit only and leaves code and query values behind", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sbl-local-"));
  const server = createServer((req, res) => {
    if (req.url === "/early.js?value=unique-private-query") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end("function uniquePrivateFunction(){document.body.dataset.check='uniquePrivateMarker';fetch('/receipt')} uniquePrivateFunction()");
    }
    if (req.url === "/late.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end("document.body.dataset.late='uniquePrivateMarker'");
    }
    if (req.url === "/not-run.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end("document.body.dataset.unexpected='never'");
    }
    if (req.url === "/receipt") return res.writeHead(204).end();
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><link rel="icon" href="data:,"><link rel="preload" as="script" href="/not-run.js">
      <body style="height:10000px"><h1>Local example</h1><script src="/early.js?value=unique-private-query"></script>
      <script>document.cookie="client=uniquePrivateMarker; Path=/";
      addEventListener("scroll",()=>{const node=document.createElement("script");node.src="/late.js";document.body.append(node)},{once:true})</script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port + "/";
  const target = join(dir, "case.json");
  let output = "";
  const result = await runSblCli(["record", url, "--output", target], {
    scanImpl: (req, deps) => {
      assert.equal(deps?.disableBrowserRetry, true);
      assert.equal(req.activeInputProbe, false);
      assert.equal(req.policyCheck, false);
      assert.equal(req.consentMode, "observe");
      assert.deepEqual(req.comparisons, []);
      return scanSiteV3(req, {
        ...deps, allowTargetLoopback: true, passiveDwellMs: 500, scrollDwellMs: 500,
        adblockEngine: { check: () => false, checkWithMethod: () => false },
        resolveCnameChain: async () => ({ chain: [], terminated: true })
      });
    },
    stdout: s => { output += s; }, stderr: s => { output += s; }
  });
  assert.equal(result, 0, output);
  assert.deepEqual(await readdir(dir), ["case.json"]);
  if (process.platform !== "win32") assert.equal((await stat(target)).mode & 0o077, 0);
  const bytes = await readFile(target);
  assert.ok(output.includes(createHash("sha256").update(bytes).digest("hex")));
  assert.ok(!output.includes(url));
  assert.doesNotMatch(bytes.toString(), /unique-private-query|uniquePrivateMarker|uniquePrivateFunction/);
  const file = await openInspectionFile(new Blob([new Uint8Array(bytes)]), new AbortController().signal);
  const arm = file.report.leadArm;
  assert.equal(arm.capture?.browser, "headless-chromium");
  assert.equal(arm.capture.navigationAgent, "headless-chrome");
  assert.equal(arm.capture.launchOrder, 1);
  assert.equal(arm.capture.attempt, 1);
  assert.ok(arm.capture && arm.capture.networkCutoffMs <= arm.durationMs);
  assert.ok(arm.capture.startOffsetMs !== null && arm.capture.startOffsetMs >= 0);
  assert.ok(arm.network.every(r => r.startedAtMs <= arm.capture!.networkCutoffMs));
  const early = arm.network.find(r => r.url.endsWith("/early.js"));
  const late = arm.network.find(r => r.url.endsWith("/late.js"));
  const preload = arm.network.find(r => r.url.endsWith("/not-run.js"));
  const frames = arm.network.find(r => r.url.endsWith("/receipt"))?.initiator?.callStack;
  assert.ok(frames?.length && frames.some(f => f.url.endsWith("/early.js")));
  assert.ok(!frames.some(f => f.functionName !== undefined));
  assert.ok(early && late && preload, "fixture must record all three script requests");
  assert.deepEqual(file.activity, {
    beforeScroll: { state: "sampled", requestIds: [early.id] },
    scroll: { state: "sampled", requestIds: [late.id] }
  });
  assert.equal(arm.cookies.find(c => c.name === "client")?.observations?.scriptAttempt, true);
  const original = JSON.parse(bytes.toString());
  const withName = structuredClone(original);
  withName.report.leadArm.network.find((r: {url:string}) => r.url.endsWith("/receipt")).initiator.callStack[0].functionName = "unexpected";
  await assert.rejects(openInspectionFile(new Blob([JSON.stringify(withName)]), new AbortController().signal));
  for (const patch of [{ state: "guessed" }, { requestIds: [early.id, early.id] }, { extra: "raw" },
    { requestIds: [late.id] }, { requestIds: [99999] }, { state: "unavailable", requestIds: [early.id] }]) {
    const copy = structuredClone(original);
    Object.assign(copy.activity.beforeScroll, patch);
    await assert.rejects(openInspectionFile(new Blob([JSON.stringify(copy)]), new AbortController().signal));
  }
});

test("a failed sampling window cannot be silently combined with a later window", async () => {
  const recorder = new LocalScriptRecorder();
  let reads = 0;
  const session = {
    send: async (method: string) => {
      if (method === "Profiler.takePreciseCoverage") { reads++; throw new Error("sample unavailable"); }
    },
    detach: async () => {}
  };
  const page = { context: () => ({ newCDPSession: async () => session }) } as unknown as Page;
  const signal = new AbortController().signal;
  await recorder.start(page, signal);
  await recorder.sample("beforeScroll", signal);
  await recorder.sample("scroll", signal);
  assert.equal(reads, 1);
  assert.deepEqual(recorder.activity, {
    beforeScroll: { state: "unavailable", requestIds: [] }, scroll: { state: "unavailable", requestIds: [] }
  });
  await assert.rejects(scanSiteV3({ url: "https://example.invalid", acquisition: "live-api" },
    { localScriptProbe: recorder }), /single read-only desktop/);
});

test("local recorder never opens a target for an invalid plan or overwrites a prior case, including races", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sbl-exclusive-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "case.json");
  const args = ["record", "https://shop.example/", "--output", target];
  const silent = { stdout: () => {}, stderr: () => {}, closeBrowserImpl: async () => {} };
  const denied = { ...silent, scanImpl: async () => assert.fail("no visit permitted") };
  for (const url of ["file:///tmp/a", "https://user:secret@shop.example/", "https://shop.example/?secret", "https://shop.example/#secret"]) {
    assert.equal(await runSblCli(["record", url, "--output", target], denied), 1);
    assert.deepEqual(await readdir(dir), []);
  }
  assert.equal(await runSblCli([...args, "--allow-loopback"], denied), 1);
  let message = "";
  assert.equal(await runSblCli(args, { ...silent, stderr: s => { message += s; }, scanImpl: async () => {
    await writeFile(target, "preserve");
    const arm = makeSyntheticArmV3();
    arm.conditions = { ...arm.conditions, activeInputProbe: false, policyCheck: false };
    arm.probes.keystrokes = { status: "skipped", reason: "probe-disabled" };
    arm.probes.policy = { status: "skipped", reason: "probe-disabled" };
    arm.keystrokes.fieldsTyped = 0;
    arm.keystrokes.fieldTypes = [];
    const report = makeSyntheticReportV3({ leadArm: arm });
    report.provenance.acquisition = "cli";
    return report;
  } }), 1);
  const recovered = (await readdir(dir)).filter(name => name !== "case.json");
  assert.equal(recovered.length, 1);
  assert.match(recovered[0], /^\.sbl-[a-f0-9-]+\.tmp$/);
  assert.ok(message.includes(recovered[0]));
  assert.ok(!message.includes(dir));
  const backup = join(dir, recovered[0]);
  if (process.platform !== "win32") assert.equal((await stat(backup)).mode & 0o077, 0);
  const bytes = await readFile(backup);
  assert.equal(JSON.parse(bytes.toString("utf8")).schema, LOCAL_RECORDING);
  assert.ok(message.includes(createHash("sha256").update(bytes).digest("hex")));
  await openInspectionFile(new Blob([Uint8Array.from(bytes)]), new AbortController().signal);
  assert.equal(await runSblCli(args, denied), 1);
  assert.equal(await readFile(target, "utf8"), "preserve");
  const invalid = { schema: LOCAL_RECORDING, activity: new LocalScriptRecorder().activity, report: makeSyntheticReportV3() };
  await assert.rejects(openInspectionFile(new Blob([JSON.stringify(invalid)]), new AbortController().signal));
});

test("a recording with no activity samples stays available and reports incomplete evidence", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sbl-missing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "gap.json");
  const report = makeSyntheticReportV3();
  report.provenance.acquisition = "cli";
  report.leadArm.conditions.activeInputProbe = false;
  report.leadArm.conditions.policyCheck = false;
  let message = "";
  const code = await runSblCli(["record", "https://shop.example/", "--output", target], {
    scanImpl: async () => report,
    stdout: s => { message += s; }, stderr: s => { message += s; }, closeBrowserImpl: async () => {}
  });
  assert.equal(code, 3);
  assert.match(message, /before scroll unavailable, scroll window unavailable/);
  assert.equal(JSON.parse(await readFile(target, "utf8")).activity.scroll.state, "unavailable");
});

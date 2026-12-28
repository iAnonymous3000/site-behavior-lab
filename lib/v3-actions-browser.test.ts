import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { chromium, type LaunchOptions } from "playwright";
import { chromiumSandboxEnabled } from "./chromium-sandbox";
import { runSblCli } from "./v3/cli";
import { actionFindings, actionMarkdown } from "./v3/actions/findings";
import { parseActionPlan, readActions, schedule, type Recording } from "./v3/actions/protocol";
import { runActions } from "./v3/actions/run";

const recipe = {
  schema: "sbl-action-plan/1", origin: "https://example.org", rounds: 1,
  consent: { path: "/choices", acceptId: "allow", rejectId: "decline", cookie: "analytics-consent" },
  tasks: [
    { kind: "article", path: "/read", controlId: null, confirmationId: null },
    { kind: "search", path: "/find", controlId: "query", confirmationId: null },
    { kind: "form", path: "/form", controlId: "field", confirmationId: null },
    { kind: "game", path: "/play", controlId: "begin", confirmationId: "playing" }
  ]
};

test("action plans are data only, scoped, bounded and counterbalanced", async () => {
  const p = parseActionPlan({ ...recipe, rounds: 2 });
  const matrix = schedule(p);
  assert.deepEqual(matrix.map(m => m.condition), ["untouched", "reject", "accept", "accept", "reject", "untouched"]);
  assert.deepEqual(matrix[3].steps.map(s => s.task), [0, 0, 4, 3, 2, 1]);
  for (const overrides of [
    { origin: "http://example.org" }, { origin: "https://127.0.0.1" }, { origin: "http://localhost:1234" },
    { origin: "http://127.0.0.1:80" }, { origin: "https://private.local" }, { origin: "https://example.org/private" },
    { rounds: 3 }, { consent: null, tasks: [] }, { tasks: [...p.tasks, p.tasks[0]] },
    { consent: { ...recipe.consent, acceptId: recipe.consent.rejectId } },
    ...[{ path: "/../delete" }, { path: "/?q=secret" }, { path: "//other.test" }, { kind: "submit" },
      { controlId: "form input" }, { controlId: null }, { value: "secret" }].map(opts => ({ tasks: [{ ...p.tasks[2], ...opts }] }))
  ]) assert.throws(() => parseActionPlan({ ...p, ...overrides }));
  for (const options of [{ actions: false, choices: true, loopback: false },
    { actions: true, choices: false, loopback: false }, { actions: true, choices: true, loopback: true }])
    await assert.rejects(runActions(p, options));
  await assert.rejects(runActions(p, { actions: true, choices: true, loopback: false }, AbortSignal.abort()));
});

async function site(t: TestContext) {
  // The shipped command requires Chromium's sandbox, including for local
  // plans. Only this test-owned loopback site uses the Linux fixture policy
  // on runners without sandbox support. Still launch the real browser.
  const launch = chromium.launch.bind(chromium);
  t.mock.method(chromium, "launch", async (options: LaunchOptions) => {
    assert.equal(options.chromiumSandbox, true);
    return launch({ ...options, chromiumSandbox: process.platform !== "linux" || chromiumSandboxEnabled() });
  });
  const hits: string[] = [];
  const server = createServer((req, res) => {
    const path = req.url!.split("?")[0];
    const on = req.headers.cookie?.includes("analytics-consent=on");
    hits.push(path);
    if (path === "/redirect") { res.writeHead(302, { Location: "/unplanned" }); res.end(); return; }
    if (path === "/refused") { res.writeHead(403); res.end("Access denied"); return; }
    if (path.startsWith("/receipt/")) { res.writeHead(204); res.end(); return; }
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    const content: Record<string, string> = {
      "/read": '<article style="height:3300px">Synthetic long article</article><script>history.replaceState({ready:true},"",location.href);addEventListener("scroll",()=>fetch("/receipt/read"),{once:true})</script>',
      "/find": '<input type=search id=query oninput="if(value.length===19)fetch(&quot;/receipt/query?q=&quot;+value)">',
      "/form": '<form action="/unplanned"><input type=text id=field oninput="if(value.length===19)fetch(&quot;/receipt/field&quot;,{method:&quot;POST&quot;,body:value})"></form>',
      "/play": '<button type=button id=begin onclick="document.getElementById(&quot;playing&quot;).hidden=false;fetch(&quot;/receipt/play&quot;)">Play</button><div hidden id=playing>Started</div>',
      "/blocked": '<button type=submit id=begin onclick="fetch(&quot;/unplanned&quot;)">Play</button><div hidden id=playing>Started</div>',
      "/focus": '<input type=text id=field oninput="this.blur()"><input type=password>',
      "/moved": '<script>history.pushState({},"","/unplanned");history.replaceState({},"","/moved")</script>',
      "/reload": '<script>location.reload()</script>',
      "/outside": '<script>fetch("http://localhost:"+location.port+"/unplanned").catch(()=>{})</script>',
      "/challenge": '<div>Verify you are human. Checking your browser.</div>',
      "/choices": '<button type=button id=allow onclick="save(1)">Accept all</button><button type=button id=decline onclick="save(0)">Reject all</button>',
      "/wrong": '<button type=button id=allow onclick="save(1)">Accept all</button><button type=button id=decline onclick="save(1)">Reject all</button>'
    };
    res.end('<!doctype html><title>' + (path === "/challenge" ? "Just a moment..." : "Exercise") +
      '</title><link rel="icon" href="data:,"><p>Private fixture content for browser exercise.</p>' +
      (content[path] ?? "") + '<script>function save(on){document.cookie="analytics-consent="+(on?"on":"off")+";Path=/";' +
      'fetch("/receipt/choice");if(on)fetch("/receipt/extra")}' +
      (on ? 'fetch("/receipt/analytics")' : "") + '</script>');
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { hits, origin: "http://127.0.0.1:" + address.port };
}

async function cli(...args: string[]) {
  let out = "", err = "";
  const code = await runSblCli(args, { stdout: s => out += s, stderr: s => err += s });
  return { code, out, err };
}

test("authorized local command, HTTP receipts, readback and offline findings agree", { timeout: 120000 }, async t => {
  const { origin, hits } = await site(t);
  const folder = await mkdtemp(join(tmpdir(), "sbl-actions-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const plan = join(folder, "recipe.json"), destination = join(folder, "file.json");
  const p = parseActionPlan({ ...recipe, origin });
  await writeFile(plan, JSON.stringify(p));
  const args = ["actions", "--plan", plan, "--output", destination, "--allow-loopback"];
  for (const extra of [[], ["--allow-choices"], ["--allow-actions"], ["--allow-actions", "--allow-actions"]]) {
    const reply = await cli(...args, ...extra);
    assert.equal(reply.code, 1);
    assert.ok(!reply.err.includes(origin));
  }
  assert.deepEqual(hits, []);
  const reply = await cli(...args, "--allow-actions", "--allow-choices");
  assert.notEqual(reply.code, 1, reply.err);
  const raw = await readFile(destination, "utf8");
  const file = readActions(JSON.parse(raw), p);
  assert.equal(reply.code, 0, JSON.stringify(file.profiles.flatMap(v => v.visits.map(s => [s.kind, s.gap, s.status]))));
  assert.equal((await stat(destination)).mode & 0o777, 0o600);
  const digest = createHash("sha256").update(raw).digest("hex");
  assert.ok(reply.out.includes(digest));
  const observed = file.profiles.flatMap(p => p.visits);
  assert.equal(observed.length, 18);
  assert.equal(observed.reduce((n, v) => n + v.before!.replies2xx + (v.after?.replies2xx ?? 0), 0), hits.length);
  const count = (path: string) => hits.filter(h => h === path).length;
  for (const path of ["read", "play", "query", "field"]) assert.equal(count("/receipt/" + path), 3);
  assert.equal(count("/receipt/choice"), 2);
  assert.equal(count("/receipt/analytics"), 5);
  assert.equal(count("/unplanned"), 0);
  assert.deepEqual(file.profiles.map(p => p.visits[1].priorSetting), ["absent", "off", "on"]);
  assert.equal(observed.filter(o => o.after?.literal2xx === 1).length, 6);
  const findings = ["findings", destination, "--plan", plan, "--expected-sha256", digest];
  const summary = await cli(...findings);
  assert.equal(summary.code, 0);
  const result = actionFindings(file, digest);
  assert.deepEqual(JSON.parse(summary.out), result);
  assert.deepEqual(result.comparisons.map(c => c.rejectMinusAccept?.replies2xx), [-1, -1, 0, 0, 0, 0]);
  const markdown = await cli(...findings, "--format", "markdown");
  assert.match(markdown.out, /Local fixture only/);
  assert.doesNotMatch(raw + summary.out + markdown.out + reply.out + reply.err,
    /127\.0\.0\.1|Private fixture|analytics-consent|\/receipt|\/choices|\/find|waterproofbackpacks|examplefieldcontent/);
  assert.equal((await cli("findings", destination)).code, 1);
  assert.equal((await cli(...findings.slice(0, -1), "0".repeat(64))).code, 1);
  assert.equal((await cli(...args, "--allow-actions", "--allow-choices")).code, 1);
  assert.throws(() => readActions(file, { ...p, rounds: 2 }));
  for (const change of [
    (v: Recording) => { v.profiles.reverse(); },
    (v: Recording) => { v.profiles[0].visits.pop(); },
    (v: Recording) => { v.profiles[0].visits[1].before!.outside2xx = 700; },
    (v: Recording) => { v.profiles[0].visits[2].after!.literalRequests = 1; },
    (v: Recording) => { v.profiles[1].visits[0].finalSetting = "on"; },
    (v: Recording) => { v.profiles[2].visits[1].gap = "stopped"; },
    (v: Recording) => { Object.assign(v.profiles[0].visits[0], { cookie: "secret" }); }
  ]) {
    const altered = structuredClone(file);
    change(altered);
    assert.throws(() => readActions(altered, p));
  }
});

test("wrong choices, challenges, redirects and non-Play controls stop the matrix", { timeout: 80000 }, async t => {
  const { origin, hits } = await site(t);
  const options = { actions: true, choices: true, loopback: true };
  const file = await runActions({ ...recipe, origin, tasks: [], consent: { ...recipe.consent, path: "/wrong" } }, options);
  assert.equal(file.profiles[1].visits[0].gap, "setting");
  assert.ok(file.profiles[2].visits.every(v => v.gap === "skipped"));
  assert.ok(actionFindings(file, "0".repeat(64)).comparisons.every(c => c.rejectMinusAccept === null));
  assert.match(actionMarkdown(actionFindings(file, "0".repeat(64))), /withheld because this step was incomplete/);
  for (const [path, reason] of [["/refused", "navigation"], ["/challenge", "challenge"],
    ["/moved", "unexpected-navigation"], ["/reload", "unexpected-navigation"], ["/outside", "proxy"],
    ["/redirect", "unexpected-navigation"], ["/blocked", "activity"], ["/focus", "activity"]]) {
    const task = path === "/focus" ? recipe.tasks[2] : recipe.tasks[3];
    const result = await runActions({ ...recipe, origin, consent: null, tasks: [{ ...task, path }, recipe.tasks[0]] }, options);
    assert.deepEqual(result.profiles[0].visits.map(v => v.gap), [reason, "skipped"]);
  }
  assert.equal(hits.filter(p => p === "/reload").length, 1);
  assert.ok(!hits.includes("/unplanned") && !hits.includes("/read"));
});

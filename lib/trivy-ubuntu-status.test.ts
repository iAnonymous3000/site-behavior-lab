import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

const script = import(path.resolve("scripts/trivy-ubuntu-status.mjs"));
const image = "sha256:" + "a".repeat(64);
const tag = "site-behavior-lab:smoke";
const cve = "CVE-2026-150246";
const fixed = "1:4.13+dfsg1-4ubuntu3.4";
const old = "1:4.13+dfsg1-4ubuntu3.2";

function fixture() {
  const issues = ["login", "passwd"].map(PkgName => ({
    PkgName, VulnerabilityID: cve, Severity: "HIGH", DataSource: { ID: "ubuntu" },
    Status: "affected", InstalledVersion: fixed, FixedVersion: undefined as string | undefined
  }));
  const result = { Class: "os-pkgs", Type: "ubuntu", Vulnerabilities: issues };
  const report = {
    SchemaVersion: 2, Trivy: { Version: "0.77.0" }, ArtifactType: "container_image", ArtifactName: tag,
    Metadata: { OS: { Family: "ubuntu", Name: "24.04" }, ImageID: image }, Results: [result]
  };
  const status = { release_codename: "noble", description: fixed, status: "released" };
  const advisory = { id: cve, packages: [{ name: "shadow", statuses: [status] }] };
  let requests = 0;
  const request = async (url: string, options: RequestInit) => {
    assert.equal(url, "https://ubuntu.com/security/cves/" + cve + ".json");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
    requests++;
    return Response.json(advisory);
  };
  const run = (cmd: string, args: string[]) => {
    if (cmd === "dpkg") {
      assert.deepEqual(args, ["--compare-versions", args[1], "ge", fixed]);
      return args[1] !== old;
    }
    assert.equal(cmd, "docker");
    if (args[0] === "image") {
      assert.deepEqual(args, ["image", "inspect", "--format", "{{.Id}}", report.ArtifactName]);
      return image;
    }
    assert.match(args.join(" "), /--network none --pull never --read-only/);
    assert.ok(args.includes("--entrypoint=/usr/bin/dpkg-query"));
    assert.ok(args.includes(image));
    assert.ok(!args.includes(report.ArtifactName));
    assert.deepEqual(args.slice(-2), ["login", "passwd"]);
    return issues.map(v => [v.PkgName, "shadow", v.InstalledVersion, "installed"].join("\t")).join("\n");
  };
  return { report, result, issues, status, advisory, run, request, requests: () => requests };
}

test("the Noble shadow release must cover every installed binary before a refresh is eligible", async () => {
  const { diagnose } = await script;
  for (const name of [tag, "site-behavior-lab:runner-base"]) {
    const f = fixture();
    f.report.ArtifactName = name;
    f.issues[1].Severity = "CRITICAL";
    const lag = await diagnose(f.report, name, f.run, f.request);
    assert.equal(lag.eligible, true);
    assert.match(lag.summary, /Possible Trivy database lag/);
    assert.equal(f.requests(), 1);
    f.issues[1].InstalledVersion = old;
    const behind = await diagnose(f.report, name, f.run, f.request);
    assert.equal(behind.eligible, false);
    assert.match(behind.summary, /Image update needed.*passwd/);
    f.issues[1].FixedVersion = fixed;
    assert.equal((await diagnose(f.report, name, f.run, f.request)).eligible, false);
    assert.equal(f.requests(), 2);
  }
});

test("ambiguous or unrelated advisories, invalid reports and mismatched images never qualify", async () => {
  const { diagnose } = await script;
  const changes: ((f: ReturnType<typeof fixture>) => void)[] = [
    f => { f.report.ArtifactName = "elsewhere:smoke"; },
    f => { f.report.Metadata.ImageID = "sha256:" + "b".repeat(64); },
    f => { f.report.Metadata.OS.Name = "22.04"; },
    f => { f.issues.length = 0; },
    f => { f.result.Class = "lang-pkgs"; },
    f => { f.issues[1].VulnerabilityID = "../test"; },
    f => { f.issues[1].PkgName = "--help"; },
    f => { f.advisory.id += "1"; },
    f => { f.advisory.packages[0].name = "passwd"; },
    f => { f.status.release_codename = "jammy"; },
    f => { f.status.status = "pending"; },
    f => { f.advisory.packages[0].statuses.push(f.status); },
    f => { f.status.description = "unknown"; }
  ];
  for (const change of changes) {
    const f = fixture();
    change(f);
    await assert.rejects(diagnose(f.report, f.report.ArtifactName, f.run, f.request), Error, String(change));
  }
});

test("a disagreeing binary version, failed response or oversized advisory leaves eligibility unknown", async () => {
  const { diagnose } = await script;
  const f = fixture();
  const stale = (cmd: string, args: string[]) => String(f.run(cmd, args)).replace(fixed, old);
  await assert.rejects(diagnose(f.report, tag, stale, f.request), /disagree/);
  assert.equal(f.requests(), 0);
  await assert.rejects(diagnose(f.report, tag, f.run, async () => new Response(null, { status: 503 })), /unavailable/);
  await assert.rejects(diagnose(f.report, tag, f.run, async () => new Response(" ".repeat(1048577))), /too large/);
});

// A diagnosis for scheduling a fresh scan. Only Trivy can clear the CI gate.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, statSync } from "node:fs";

const pkg = /^[a-z0-9][a-z0-9+.-]{0,127}$/;
const version = /^(?:[0-9]+:)?[0-9][A-Za-z0-9.+~-]{0,127}$/;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);

class UnknownStatus extends Error {}

function check(condition, message) {
  if (!condition) throw new UnknownStatus(message);
}

function command(name, args) {
  const result = spawnSync(name, args, {
    timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024, encoding: "utf8",
    env: { PATH: process.env.PATH, LC_ALL: "C" }
  });
  check(!result.error && (name === "dpkg" ? !result.stderr && [0, 1].includes(result.status) : result.status === 0),
    name + " could not verify the package inventory or version");
  return name === "dpkg" ? result.status === 0 : result.stdout.trim();
}

async function advisory(id, request) {
  const response = await request("https://ubuntu.com/security/cves/" + id + ".json", {
    redirect: "error", signal: AbortSignal.timeout(6_000)
  });
  check(response.status === 200, "Canonical advisory unavailable");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    check(bytes <= 1024 * 1024, "Canonical advisory too large");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  check(data.id === id && Array.isArray(data.packages), "unmatched Canonical advisory");
  return data.packages;
}

export async function diagnose(report, tag, run = command, request = fetch) {
  check(["site-behavior-lab:runner-base", "site-behavior-lab:smoke"].includes(tag) &&
    report.SchemaVersion === 2 && report.Trivy?.Version === "0.77.0" &&
    report.ArtifactType === "container_image" && report.ArtifactName === tag &&
    report.Metadata?.OS?.Family === "ubuntu" && report.Metadata.OS.Name === "24.04" &&
    Array.isArray(report.Results), "expected the pinned Trivy Ubuntu 24.04 image report");

  const findings = [];
  for (const result of report.Results) {
    if (result.Vulnerabilities === undefined) continue;
    check(Array.isArray(result.Vulnerabilities), "invalid vulnerability list");
    for (const v of result.Vulnerabilities) {
      if (["LOW", "MEDIUM", "UNKNOWN"].includes(v.Severity)) continue;
      check(["HIGH", "CRITICAL"].includes(v.Severity) && result.Class === "os-pkgs" &&
        result.Type === "ubuntu" && v.DataSource?.ID === "ubuntu" &&
        matches(/^CVE-[0-9]{4}-[0-9]{4,12}$/, v.VulnerabilityID) &&
        matches(pkg, v.PkgName) && matches(version, v.InstalledVersion),
      "unsupported or incomplete blocking finding");
      if (v.FixedVersion !== undefined && v.FixedVersion !== "") {
        return { eligible: false, summary: v.VulnerabilityID + " " + v.PkgName + " has Trivy fix information. Check the image pin." };
      }
      check(v.Status === "affected", "unrecognized Trivy status");
      findings.push(v);
    }
  }
  check(findings.length > 0 && findings.length <= 20 &&
    new Set(findings.map(v => v.VulnerabilityID)).size <= 5, "no blocking findings or diagnosis limit exceeded");

  const image = run("docker", ["image", "inspect", "--format", "{{.Id}}", tag]);
  check(matches(/^sha256:[0-9a-f]{64}$/, image) && image === report.Metadata.ImageID, "image identity mismatch");
  const names = [...new Set(findings.map(v => v.PkgName))];
  const rows = run("docker", ["run", "--rm", "--network", "none", "--pull", "never", "--read-only",
    "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=65534:65534", "--pids-limit=32",
    "--memory=128m", "--entrypoint=/usr/bin/dpkg-query", image, "-W",
    '-f=${Package}\\t${source:Package}\\t${Version}\\t${db:Status-Status}\\n', ...names]);
  const inventory = new Map();
  for (const line of rows.split("\n")) {
    const [name, source, binary, status, ...extra] = line.split("\t");
    check(names.includes(name) && !inventory.has(name) && matches(pkg, source) &&
      status === "installed" && !extra.length, "incomplete or ambiguous dpkg inventory");
    inventory.set(name, { source, binary });
  }
  const advisories = new Map();
  const details = [];
  for (const { VulnerabilityID: id, PkgName: name, InstalledVersion: installed } of findings) {
    check(inventory.get(name)?.binary === installed, "Trivy and dpkg disagree on installed version");
    const { source } = inventory.get(name);
    if (!advisories.has(id)) advisories.set(id, await advisory(id, request));
    const statuses = advisories.get(id).filter(p => p.name === source)
      .flatMap(p => p.statuses).filter(s => s.release_codename === "noble");
    check(statuses.length === 1 && statuses[0].status === "released" &&
      matches(version, statuses[0].description), "no unambiguous Canonical Noble release for " + source);
    const fixed = statuses[0].description;
    const detail = id + " " + name + " (" + source + ") installed " + installed + ", Canonical released " + fixed;
    if (!run("dpkg", ["--compare-versions", installed, "ge", fixed])) {
      return { eligible: false, summary: "Image update needed. " + detail };
    }
    details.push(detail);
  }
  return { eligible: true, summary: "Possible Trivy database lag. " + details.join("\n") };
}

async function main() {
  try {
    const [path, tag, ...extra] = process.argv.slice(2);
    check(path && tag && !extra.length, "expected report path and local image tag");
    const file = statSync(path);
    check(file.isFile() && file.size <= 32 * 1024 * 1024, "invalid or oversized report");
    const result = await diagnose(JSON.parse(readFileSync(path, "utf8")), tag);
    console.log(result.summary);
    if (result.eligible && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "eligible=true\n");
  } catch (error) {
    console.log("Ubuntu status unknown.", error instanceof UnknownStatus ? error.message : "Unable to verify the report, image or advisory.");
  }
  console.log("The Trivy gate remains blocking until a clean scan.");
}

if (import.meta.main) void main();

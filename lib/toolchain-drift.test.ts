import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { NODE_ADBLOCK_ENGINE_VERSION, NODE_PLAYWRIGHT_VERSION } from "./legacy-methodology";

type ToolchainDriftHelpers = {
  latestNodeInLine(releases: unknown, pinned: string): string;
  assertPinnedSeccompProfile(playwrightVersion: string, localProfile: unknown, taggedProfile: unknown): void;
  driftRows(
    pinned: {
      node: string;
      adblock: string;
      playwright: string;
      chromium: { version: string };
      tldts: string;
      pdfjs: string;
      undici: string;
    },
    upstream: {
      node: string;
      adblock: string;
      playwright: string;
      chromeStable: string;
      tldts: string;
      pdfjs: string;
      undici: string;
    }
  ): Array<{
    component: string;
    pinned: string;
    upstream: string;
    drift: boolean;
    actionable: boolean;
    action: string;
  }>;
  markdownReport(
    rows: Array<{
      component: string;
      pinned: string;
      upstream: string;
      drift: boolean;
      actionable: boolean;
      action: string;
    }>,
    checkedAt: string,
    preload?: { message: string }
  ): string;
  resolvedLockedDependency(packageLock: unknown, name: string): string;
};

const nativeImport = new Function("specifier", "return import(specifier)") as (
  specifier: string
) => Promise<ToolchainDriftHelpers>;
const helpers = nativeImport(
  pathToFileURL(path.join(process.cwd(), "scripts", "check-toolchain-drift.mjs")).href
);

test("the README names the measurement versions used for new v3 reports", () => {
  const readme = readFileSync("README.md", "utf8");
  const v3 = readme.split("## Measurement identity")[1]?.split("<details>")[0] ?? "";
  const { browsers } = JSON.parse(readFileSync("node_modules/playwright-core/browsers.json", "utf8")) as {
    browsers: Array<{ name: string; browserVersion?: string }>;
  };
  const chromium = browsers.find((browser) => browser.name === "chromium-headless-shell")?.browserVersion;
  assert.ok(chromium);
  const documented = new Set(v3.match(/\b\d+(?:\.\d+){2,}\b/g));
  for (const version of [NODE_PLAYWRIGHT_VERSION, chromium, NODE_ADBLOCK_ENGINE_VERSION.replace("adblock-rust-", "")]) {
    assert.ok(documented.has(version), `the v3 measurement description must name ${version}`);
  }
});

const reviewedSeccompDigests: Readonly<Record<string, string>> = {
  // microsoft/playwright v1.61.1 utils/docker/seccomp_profile.json
  "1.61.1": "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849",
  // v1.62.0 ships the SAME bytes: the upstream profile was fetched at that tag
  // and is byte-identical to v1.61.1's, so the container's syscall policy did
  // not move with the toolchain. Same digest here records a completed review,
  // not a skipped one.
  "1.62.0": "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849",
  // v1.62.1 likewise: utils/docker/seccomp_profile.json at that tag is
  // byte-identical to the reviewed file, fetched and compared when the
  // measurement epoch moved. Reviewed, not skipped.
  "1.62.1": "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849",
  // v1.63.0 likewise: utils/docker/seccomp_profile.json at the v1.63.0 tag
  // (commit 1b025d7e20a026371cd5f98ba0cdce48892737c8) was fetched and is
  // byte-identical to the committed profile. Reviewed, not skipped.
  "1.63.0": "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849",
  // v1.64.1 likewise: utils/docker/seccomp_profile.json at the v1.64.1 tag
  // (commit cfe490d941f992655948eee8fd4fd94e1c4234bf) was fetched and is
  // byte-identical to the committed profile. Reviewed, not skipped.
  "1.64.1": "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849",
  // v1.65.0 likewise: utils/docker/seccomp_profile.json at the v1.65.0 tag
  // (commit a1f35e1955976e84411f9c10358228a80b763ebe) was fetched and is
  // byte-identical to the committed profile. Reviewed, not skipped.
  "1.65.0": "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849",
  // v1.65.1 likewise: utils/docker/seccomp_profile.json at the v1.65.1 tag
  // (commit bbd948344ea9a60bf1e6f125c02ca99b2b51593b) was fetched and is
  // byte-identical to the committed profile. Reviewed, not skipped.
  "1.65.1": "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849",
  // Reviewed at v1.66.0 (3c14ce782706e0a5c474a7034e5eafbd4fe0b7a4).
  // The profile matches v1.65.1 byte for byte.
  "1.66.0": "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849",
  // v1.66.1 utils/docker/seccomp_profile.json matched the committed bytes on 2026-12-21.
  "1.66.1": "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849"
};

test("promotion CI pins the reviewed seccomp bytes to the exact Playwright version", () => {
  const packageJson = JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as {
    dependencies?: { playwright?: string };
  };
  const packageLock = JSON.parse(readFileSync(path.join(process.cwd(), "package-lock.json"), "utf8")) as {
    packages?: Record<string, { version?: string }>;
  };
  const playwrightVersion = packageJson.dependencies?.playwright;
  if (typeof playwrightVersion !== "string") assert.fail("package.json must pin Playwright exactly");
  assert.equal(playwrightVersion, packageLock.packages?.["node_modules/playwright"]?.version);
  const expectedDigest = reviewedSeccompDigests[playwrightVersion];
  assert.ok(expectedDigest, "Playwright pin needs a reviewed profile digest");

  const profileBytes = readFileSync(path.join(process.cwd(), "scripts", "playwright-seccomp-profile.json"));
  assert.equal(createHash("sha256").update(profileBytes).digest("hex"), expectedDigest);
});

test("Playwright's seccomp profile stays locked to the exact package tag", async () => {
  const { assertPinnedSeccompProfile } = await helpers;
  const localProfile = JSON.parse(
    readFileSync(path.join(process.cwd(), "scripts", "playwright-seccomp-profile.json"), "utf8")
  ) as { defaultAction: string };
  const matchingTaggedProfile = structuredClone(localProfile);

  assert.doesNotThrow(() => assertPinnedSeccompProfile("1.61.1", localProfile, matchingTaggedProfile));

  matchingTaggedProfile.defaultAction = "SCMP_ACT_ALLOW";
  assert.throws(
    () => assertPinnedSeccompProfile("1.61.1", localProfile, matchingTaggedProfile),
    /does not match Playwright v1\.61\.1/
  );
});

test("a browser major ahead of or behind Chrome Stable is informational", async () => {
  const { driftRows, markdownReport } = await helpers;
  const versions = {
    node: "26.15.1",
    adblock: "0.13.7",
    playwright: "1.66.0",
    tldts: "7.6.8",
    pdfjs: "6.5.438",
    undici: "8.14.1"
  };
  for (const [chromeStable, expected, excluded] of [
    ["159.0.8154.58", "ahead of Chrome Stable", "waiting on stable Playwright"],
    ["161.0.0.0", "waiting on stable Playwright", "ahead of Chrome Stable"]
  ]) {
    const rows = driftRows(
      { ...versions, chromium: { version: "160.0.8195.19" } },
      { ...versions, chromeStable }
    );
    const chromium = rows.find((row) => row.component.startsWith("Bundled Chromium"));
    assert.equal(chromium?.drift, true);
    assert.equal(rows.some((row) => row.actionable), false);

    const report = markdownReport(rows, "2026-12-12T00:00:00.000Z");
    assert.ok(report.includes(`| ${expected} |`));
    assert.ok(!report.includes(excluded));
    assert.match(report, /supported upgrade paths/);
    assert.doesNotMatch(report, /\*\*Bundled Chromium/);
  }
});

test("Node drift follows only stable releases on the pinned line and rejects a stale index", async () => {
  const { latestNodeInLine } = await helpers;
  const versions = ["v27.0.0", "v26.10.10", "v26.9.12", "v26.11.0-rc.1", "v26.10.9", "v25.99.0"];
  const releases = versions.map(version => ({ version }));
  assert.equal(latestNodeInLine(releases, "26.9.12"), "26.10.10");
  assert.equal(latestNodeInLine(releases.reverse(), "26.10.10"), "26.10.10");
  assert.throws(() => latestNodeInLine(releases, "26.11.0"), /pinned version/);
  assert.throws(() => latestNodeInLine(null, "26.9.12"), /release index/);
});

test("supported package upgrades remain actionable", async () => {
  const { driftRows } = await helpers;
  const rows = driftRows(
    {
      node: "26.15.1",
      adblock: "0.13.1",
      playwright: "1.60.0",
      chromium: { version: "148.0.0.0" },
      tldts: "7.4.8",
      pdfjs: "6.3.289",
      undici: "8.11.2"
    },
    {
      node: "26.16.0",
      adblock: "0.13.2",
      playwright: "1.61.1",
      chromeStable: "150.0.0.0",
      tldts: "7.4.9",
      pdfjs: "6.4.299",
      undici: "8.12.2"
    }
  );

  assert.deepEqual(
    rows.map((row) => [row.component, row.actionable]),
    [
      ["Node.js", true],
      ["adblock-rust", true],
      ["Playwright", true],
      ["Bundled Chromium / Chrome Stable (Linux)", false],
      ["tldts", true],
      ["pdfjs-dist", false],
      ["undici", false]
    ]
  );
});

test("the maintenance report distinguishes same-major browser builds and names the estimated cutoff", async () => {
  const { markdownReport } = await helpers;
  const report = markdownReport([{
    component: "Bundled Chromium / Chrome Stable (Linux)",
    pinned: "159.0.8154.6", upstream: "159.0.8154.58", drift: false, actionable: false, action: ""
  }], "2026-12-12T00:00:00Z", { message: "Estimated cutoff 2027-01-20." });
  assert.match(report, /same major/);
  assert.match(report, /Estimated cutoff 2027-01-20/);
  assert.match(report, /toolchain-epoch\.md/);
});

test("pdf.js and undici drift at the version the lock resolves and move only through their detector guard", async () => {
  const { driftRows, resolvedLockedDependency } = await helpers;
  // package.json declares pdfjs-dist as a range, so a regenerated lock can
  // resolve a newer release than the range names. npm ci installs that one.
  const packageLock = {
    packages: {
      "": { devDependencies: { "pdfjs-dist": "^6.3.289", undici: "8.11.2" } },
      "node_modules/pdfjs-dist": { version: "6.4.299" },
      "node_modules/undici": { version: "8.11.2" }
    }
  };
  assert.equal(resolvedLockedDependency(packageLock, "pdfjs-dist"), "6.4.299");
  assert.equal(resolvedLockedDependency(packageLock, "undici"), "8.11.2");
  assert.throws(
    () => resolvedLockedDependency({ packages: { "node_modules/undici": { version: "8.11.2" } } }, "undici"),
    /must declare undici/
  );
  assert.throws(
    () => resolvedLockedDependency({ packages: { "": { devDependencies: { undici: "8.11.2" } } } }, "undici"),
    /resolved undici version is missing or malformed/
  );

  const rows = driftRows(
    {
      node: "26.15.1",
      adblock: "0.13.3",
      playwright: "1.63.0",
      chromium: { version: "153.0.8010.12" },
      tldts: "7.4.16",
      pdfjs: "6.3.289",
      undici: "8.11.2"
    },
    {
      node: "26.15.1",
      adblock: "0.13.3",
      playwright: "1.63.0",
      chromeStable: "153.0.8010.70",
      tldts: "7.4.16",
      pdfjs: "6.3.289",
      undici: "8.12.2"
    }
  );
  assert.deepEqual(
    rows.filter((row) => row.actionable).map((row) => row.component),
    []
  );
  for (const row of rows.filter((candidate) => ["pdfjs-dist", "undici"].includes(candidate.component))) {
    assert.match(row.action, /detector epoch/);
    const guard = /lib\/[\w.-]+\.test\.ts/.exec(row.action)?.[0];
    assert.ok(guard && existsSync(path.join(process.cwd(), guard)), `${row.component} must name its existing guard`);
  }
});

test("a pin ahead of the registry needs review and a private utility update stays visible", async () => {
  const { driftRows, markdownReport } = await helpers;
  const shared = { node: "26.15.1", adblock: "0.13.7", playwright: "1.66.1", tldts: "7.10.0", pdfjs: "6.5.438", undici: "8.14.1" };
  const pinned = { ...shared, chromium: { version: "160.0.0.2" } };
  const upstream = { ...shared, chromeStable: "160.0.0.1", undici: "8.14.2" };
  const diff = driftRows(pinned, { ...upstream, tldts: "7.9.99" });
  assert.deepEqual(diff.filter(row => row.actionable).map(row => row.component), ["tldts"]);
  const report = markdownReport(diff, "2026-12-23");
  assert.match(report, /pin ahead of upstream/);
  assert.match(report, /withdrawal or rollback/);
  assert.doesNotMatch(report, /upgrade available|Update the exact npm pin/);
  const tools = driftRows(pinned, upstream);
  assert.ok(!tools.some(row => row.actionable));
  const info = markdownReport(tools, "2026-12-23");
  assert.match(info, /undici .*newer release, private tooling/);
  assert.doesNotMatch(info, /pins match/);
});

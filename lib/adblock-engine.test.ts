import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSyncBounded } from "./bounded-spawn";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import {
  REQUEST_TYPE_MAP,
  adblockEngineStatus,
  adblockListMeta,
  checkAdblockDetailed,
  getAdblockEngine,
  mapRequestType,
  shortFilterListName
} from "./adblock-engine";
import { NODE_ADBLOCK_ENGINE_VERSION } from "./legacy-methodology";

type VendoredMetadata = {
  sourceCount: number;
  fetchedAt: string;
  manifestDigest: string;
};

function vendoredMetadata(): VendoredMetadata {
  return JSON.parse(
    readFileSync(path.join(process.cwd(), "lib", "adblock-wasm", "brave-default-filters.meta.json"), "utf8")
  ) as VendoredMetadata;
}

/**
 * Loads the vendored wasm engine over hand-written rules, so a type mapping can
 * be checked against the engine that actually answers in production without
 * depending on which rules this week's Brave snapshot happens to carry.
 */
function syntheticEngine(rules: string, { debug = false } = {}) {
  const vendorRequire = createRequire(__filename);
  const glue = vendorRequire(
    path.join(process.cwd(), "lib", "adblock-wasm", "sbl_adblock_wasm.js")
  ) as typeof import("./adblock-wasm/sbl_adblock_wasm");
  return debug ? glue.AdblockEngine.newWithDebug(rules) : new glue.AdblockEngine(rules);
}

/** The exact set of resource types the pinned playwright-core can report. */
function playwrightResourceTypes(): Set<string> {
  const bundle = readFileSync(
    path.join(process.cwd(), "node_modules", "playwright-core", "lib", "coreBundle.js"),
    "utf8"
  );
  const start = bundle.indexOf("function toResourceType(");
  assert.notEqual(start, -1, "playwright-core no longer spells toResourceType; re-derive the resource type vocabulary");
  const body = bundle.slice(start, bundle.indexOf("\n}", start));
  const reported = new Set([...body.matchAll(/return "([a-z]+)"/g)].map((match) => match[1]));
  assert.ok(reported.has("other") && reported.size >= 10, "toResourceType parse looks wrong, not a real vocabulary");
  return reported;
}

test("mapRequestType maps Playwright resource types to adblock request types", () => {
  assert.equal(mapRequestType("script"), "script");
  assert.equal(mapRequestType("stylesheet"), "stylesheet");
  assert.equal(mapRequestType("image"), "image");
  assert.equal(mapRequestType("font"), "font");
  assert.equal(mapRequestType("xhr"), "xmlhttprequest");
  assert.equal(mapRequestType("fetch"), "xmlhttprequest");
  assert.equal(mapRequestType("websocket"), "websocket");
});

test("a frame navigation is typed subdocument, which is a different filter option", () => {
  // Playwright reports `document` for a navigation in any frame, but
  // adblock-rust separates the top-level `document` from a nested
  // `subdocument`. Typing every iframe load as `document` evaluated
  // $document and $subdocument rules against the wrong type on any site with a
  // third-party frame, which moves the published Shields counts.
  assert.equal(mapRequestType("document"), "document");
  assert.equal(mapRequestType("document", { subFrame: false }), "document");
  assert.equal(mapRequestType("document", { subFrame: true }), "subdocument");
  // The flag only reclassifies navigations; a subresource loaded from inside a
  // frame keeps its own type.
  assert.equal(mapRequestType("script", { subFrame: true }), "script");
  assert.equal(mapRequestType("image", { subFrame: true }), "image");
  assert.equal(mapRequestType("totally-unknown", { subFrame: true }), "other");
});

test("a sendBeacon or <a ping> request is typed ping, which is a different filter option", () => {
  // Playwright reports `ping` for navigator.sendBeacon() and for <a ping>
  // navigations, and adblock-rust has a real Ping request type. Folding ping
  // into `other` evaluated every beacon against the wrong request type, so no
  // $ping rule in the vendored Brave lists could match and the beacon channel
  // was published as unmatched by Shields.
  assert.equal(mapRequestType("ping"), "ping");
  assert.equal(mapRequestType("ping", { subFrame: true }), "ping");

  const engine = syntheticEngine("||probe.example^$ping");
  const beacon = ["https://probe.example/collect", "https://site.example/"] as const;
  assert.equal(engine.check(beacon[0], beacon[1], mapRequestType("ping")), true);
  // The fallback the mapper used to return misses that rule outright.
  assert.equal(engine.check(beacon[0], beacon[1], "other"), false);
});

test("mapRequestType falls back to 'other' for unknown or non-network types", () => {
  assert.equal(mapRequestType("eventsource"), "xmlhttprequest");
  assert.equal(mapRequestType("manifest"), "other");
  assert.equal(mapRequestType("texttrack"), "other");
  assert.equal(mapRequestType("totally-unknown"), "other");
  // `cspreport` is deliberate rather than incidental: this engine build matches
  // nothing at all for a request typed `csp_report`, while `other` still lets
  // untyped and $other rules apply.
  assert.equal(mapRequestType("cspreport"), "other");
  const engine = syntheticEngine("||probe.example^");
  const report = ["https://probe.example/csp", "https://site.example/"] as const;
  assert.equal(engine.check(report[0], report[1], mapRequestType("cspreport")), true);
  assert.equal(engine.check(report[0], report[1], "csp_report"), false);
});

test("REQUEST_TYPE_MAP names every resource type the pinned Playwright can report", () => {
  // Three files restate this vocabulary. An unnamed type silently degrades to
  // `other`, which is how the ping gap survived, so a Playwright upgrade that
  // adds a type has to fail here instead of quietly widening the fold.
  const unmapped = [...playwrightResourceTypes()].filter(
    (resourceType) => !Object.prototype.hasOwnProperty.call(REQUEST_TYPE_MAP, resourceType)
  );
  assert.deepEqual(
    unmapped,
    [],
    `playwright-core reports resource types REQUEST_TYPE_MAP does not name: ${unmapped.join(", ")}`
  );
});

test("adblockListMeta exposes the verified snapshot identity", () => {
  const vendored = vendoredMetadata();
  assert.deepEqual(adblockListMeta(), {
    source: "Brave default ad-block lists",
    lists: vendored.sourceCount,
    fetchedAt: vendored.fetchedAt,
    manifestDigest: vendored.manifestDigest
  });
  assert.match(vendored.manifestDigest, /^[a-f0-9]{64}$/);
});

test("adblockEngineStatus pairs the loaded engine version with the list manifest", async () => {
  const vendored = vendoredMetadata();
  const status = await adblockEngineStatus();

  assert.equal(status.active, true);
  if (!status.active) return;
  assert.equal(status.version, NODE_ADBLOCK_ENGINE_VERSION);
  assert.equal(status.engineVersion, NODE_ADBLOCK_ENGINE_VERSION);
  assert.equal(status.manifestDigest, vendored.manifestDigest);
  assert.equal(status.lists, vendored.sourceCount);
});

test("isolated adblock loads require the pinned glue, WASM and decoded rules", t => {
  const cwd = mkdtempSync(path.join(tmpdir(), "sbl-desktop-filter-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const folder = path.join(cwd, "lib/adblock-wasm");
  mkdirSync(folder, { recursive: true });
  const assets = ["sbl_adblock_wasm.js", "sbl_adblock_wasm_bg.wasm", "brave-default-filters.txt.gz"];
  // Give the corruption and recovery tests their own package, including its
  // adjacent assets. A caller's current directory must never shadow them.
  const isolated = path.join(cwd, "lib/adblock-engine.js");
  mkdirSync(path.join(cwd, "tools/adblock-wasm"), { recursive: true });
  for (const file of [
    "lib/adblock-engine.js", "lib/legacy-methodology.js", "lib/adblock-wasm/brave-default-filters.meta.json",
    "tools/adblock-wasm/reproducibility-contract.json"
  ]) copyFileSync(path.resolve(__dirname, "..", file), path.join(cwd, file));
  const env = { ...process.env, NODE_PATH: path.resolve("node_modules") };
  const load = (entry = isolated) => {
    const child = spawnSyncBounded(process.execPath, ["-e", `
      const api = require(process.argv[1]);
      Promise.all([api.getAdblockEngine(), api.getAdblockEngine()]).then(([engine, same]) => {
        if (engine !== same) process.exitCode = 1;
        process.stdout.write(engine ? "available" : "disabled");
      });
    `, entry], { cwd, env, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout;
  };
  for (const name of assets) copyFileSync(path.join("lib/adblock-wasm", name), path.join(folder, name));
  assert.equal(load(), "available");
  const recovery = spawnSyncBounded(process.execPath, ["-e", `
    const fs = require("node:fs");
    const file = "lib/adblock-wasm/sbl_adblock_wasm.js";
    const original = fs.readFileSync(file);
    const api = require(process.argv[1]);
    const assert = require("node:assert/strict");
    (async () => {
      fs.writeFileSync(file, "");
      const failed = api.getAdblockEngine();
      assert.equal(failed, api.getAdblockEngine());
      assert.equal(await failed, null);
      fs.writeFileSync(file, original);
      const again = api.getAdblockEngine();
      assert.equal(again, api.getAdblockEngine());
      assert.ok(await again);
      assert.equal(again, api.getAdblockEngine());
    })();
  `, isolated], { cwd, env, encoding: "utf8" });
  assert.equal(recovery.status, 0, recovery.stderr);
  for (const name of assets) {
    const target = path.join(folder, name);
    const bytes = readFileSync(target);
    // Same lengths. A whitespace change in the JS would still evaluate.
    if (name.endsWith(".js")) bytes[bytes.indexOf(10)] = 32;
    else bytes[Math.floor(bytes.length / 2)] ^= 1;
    writeFileSync(target, bytes);
    assert.equal(load(), "disabled", name);
    assert.equal(load(require.resolve("./adblock-engine")), "available", name);
    copyFileSync(path.join("lib/adblock-wasm", name), target);
  }
});

test("the desktop simulation uses one detailed ruleset and skips mobile-only lists", async () => {
  const detailed = await getAdblockEngine();
  assert.ok(detailed);
  assert.equal((await getAdblockEngine()) === detailed, true);
  assert.equal(detailed.sourceCount?.(), vendoredMetadata().sourceCount);
  const ios = checkAdblockDetailed(detailed, "https://eviltracker.net/", "https://example.org/", "subdocument");
  assert.doesNotMatch(ios.filterList ?? "", /brave-ios-specific/);
  const exceptions = detailed as { skipCnameForDocument?: (url: string) => boolean };
  assert.equal(exceptions.skipCnameForDocument?.("https://www.google.co.uk/"), true);
  for (const host of ["google.github.io", "www.google.blogspot.com", "google.invalid", "google.example"]) {
    assert.equal(exceptions.skipCnameForDocument?.("https://" + host + "/"), false, host);
  }
  assert.equal(exceptions.skipCnameForDocument?.("https://www.google.example.com/"), false);
  assert.equal(exceptions.skipCnameForDocument?.("https://media.crackle.com/"), true);
  assert.equal(exceptions.skipCnameForDocument?.("https://notcrackle.com/"), false);
});

test("Shields retains list line numbers and separates strict matches from redirect suggestions", () => {
  const engine = syntheticEngine([
    "! ===== source: https://example.com/custom.txt =====", "", "",
    "||shop.example^$script,strict1p", "||ad.example^$script,redirect=noopjs",
    "||ad.example^$image,redirect-rule=1x1.gif", "@@||ad.example/exempt$script"
  ].join("\n"), { debug: true });
  const check = (host: string, type: string) => checkAdblockDetailed(engine, `https://${host}`, "https://shop.example/", type);
  assert.equal(check("shop.example", "script").filterLine, 3);
  assert.equal(check("shop.example", "script").shouldBlockStandard, true);
  assert.equal(check("cdn.shop.example", "script").shouldBlockAggressive, false);
  assert.equal(check("ad.example", "script").redirect, "noop.js");
  assert.equal(check("ad.example", "image").redirect, "1x1.gif");
  assert.equal(check("ad.example", "image").shouldBlockAggressive, false);
  assert.equal(check("ad.example/exempt", "script").shouldBlockAggressive, false);
});

test("a rule that also names popups applies to its other request types only", () => {
  const engine = syntheticEngine([
    "||both.example^$script,popup", "||only.example^$popup", "||plain.example^$script",
    "@@||plain.example/open$popup"
  ].join("\n"), { debug: true });
  const blocks = (host: string, type: string) =>
    checkAdblockDetailed(engine, `https://${host}`, "https://shop.example/", type).shouldBlockStandard;
  assert.equal(blocks("both.example/a", "script"), true);
  assert.equal(blocks("both.example/a", "image"), false);
  for (const type of ["script", "document", "subdocument"]) assert.equal(blocks("only.example/a", type), false, type);
  assert.equal(blocks("plain.example/open", "script"), true);
});

test("$to= restricts a script rule to the destination domain and honors excluded subdomains", () => {
  const rule = "/probe.js|$script,to=example.org|~assets.example.org";
  const engine = syntheticEngine(rule, { debug: true });
  const check = (host: string) =>
    checkAdblockDetailed(engine, `https://${host}/probe.js`, "https://example.com/", "script");
  const blocked = check("cdn.example.org");
  assert.equal(blocked.shouldBlockStandard, true);
  assert.equal(blocked.shouldBlockAggressive, true);
  assert.equal(blocked.filter, rule);
  for (const host of ["assets.example.org", "cdn.assets.example.org", "other.example.net"]) {
    const allowed = check(host);
    assert.equal(allowed.matched, false, host);
    assert.equal(allowed.shouldBlockStandard, false, host);
    assert.equal(allowed.shouldBlockAggressive, false, host);
  }
});

test("detailed adblock engine exposes matched rule, originating list, exceptions, removeparam, and Standard vs Aggressive verdicts", async () => {
  const rules = [
    "! ===== source: https://easylist.to/easylist/easyprivacy.txt =====",
    "||tracker.example^",
    "||site.example/analytics.js",
    "||clean.example^$removeparam=fbclid",
    "@@||allowed.example^",
    "||allowed.example^",
    "! ===== source: https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/brave-firstparty.txt =====",
    "||metrics.site.example^"
  ].join("\n");

  const engine = syntheticEngine(rules, { debug: true });
  assert.equal(engine.sourceCount(), 2);

  // Third-party tracker blocked in both Standard and Aggressive with rule + list attribution
  const thirdParty = checkAdblockDetailed(engine, "https://tracker.example/hit.js", "https://site.example/", "script");
  assert.equal(thirdParty.shouldBlockStandard, true);
  assert.equal(thirdParty.shouldBlockAggressive, true);
  assert.equal(thirdParty.filter, "||tracker.example^");
  assert.equal(shortFilterListName(thirdParty.filterList), "easyprivacy.txt");

  // Generic rule matching a first-party URL: Aggressive blocks, Standard lets through
  const firstPartyGeneric = checkAdblockDetailed(
    engine,
    "https://site.example/analytics.js",
    "https://site.example/",
    "script"
  );
  assert.equal(firstPartyGeneric.isThirdParty, false);
  assert.equal(firstPartyGeneric.shouldBlockAggressive, true);
  assert.equal(firstPartyGeneric.shouldBlockStandard, false);

  // Brave first-party list rule blocks even in Standard mode
  const firstPartyBrave = checkAdblockDetailed(
    engine,
    "https://metrics.site.example/collect",
    "https://site.example/",
    "xmlhttprequest"
  );
  assert.equal(firstPartyBrave.shouldBlockStandard, true);
  assert.equal(shortFilterListName(firstPartyBrave.filterList), "Brave/brave-firstparty.txt");

  // Exception overrides blocking filter and reports both rule & exception
  const excepted = checkAdblockDetailed(engine, "https://allowed.example/app.js", "https://site.example/", "script");
  assert.equal(excepted.shouldBlock, false);
  assert.equal(excepted.matched, true);
  assert.equal(excepted.exception, "@@||allowed.example^");

  // $removeparam returns rewrittenUrl
  const stripped = checkAdblockDetailed(
    engine,
    "https://clean.example/page?fbclid=123&keep=1",
    "https://site.example/",
    "document"
  );
  assert.equal(stripped.shouldBlock, false);
  assert.equal(stripped.rewrittenUrl, "https://clean.example/page?keep=1");

  // Real vendored Brave lists load cleanly and attribute doubleclick.net with rule + list
  const live = await getAdblockEngine();
  assert.ok(live, "detailed adblock engine must load vendored Brave lists");
  assert.equal(live.sourceCount?.(), vendoredMetadata().sourceCount);
  const liveHit = checkAdblockDetailed(
    live,
    "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
    "https://example.org/",
    "script"
  );
  assert.equal(liveHit.shouldBlockStandard, true);
  assert.ok(liveHit.filter && liveHit.filter.length > 0);
  assert.ok(liveHit.filterList && liveHit.filterList.startsWith("https://"));
});

test("event streams honor XHR block rules and exemptions", () => {
  const type = mapRequestType("eventsource");
  const url = "https://stream.example/events";
  const source = "https://site.example/";
  const block = syntheticEngine("||stream.example^$xhr");
  const allow = syntheticEngine("||stream.example^\n@@||stream.example^$xhr");
  assert.equal(block.check(url, source, type), true);
  assert.equal(allow.check(url, source, type), false);
  assert.equal(block.check(url, source, "other"), false);
  assert.equal(allow.check(url, source, "other"), true);
});

test("compiled rules honor regex exceptions and independent first-party matches", () => {
  const engine = syntheticEngine([
    "! ===== source: https://lists.example/filters.txt =====",
    "||shop.example/ad.js$script",
    "/ads[0-9]+[.]js/$script",
    "@@/allow-ads[0-9]+[.]js/$script",
    "@@||shop.example/ad.js?except$script",
    "! ===== source: https://lists.example/brave-firstparty.txt =====",
    "||shop.example/ad.js$script"
  ].join("\n"), { debug: true });
  const check = (path: string) => checkAdblockDetailed(engine, "https://shop.example/" + path, "https://shop.example/", "script");
  assert.equal(check("ads2.js").shouldBlockAggressive, true);
  assert.equal(check("allow-ads2.js").shouldBlockAggressive, false);
  assert.equal(check("ad.js").shouldBlockStandard, true);
  assert.equal(check("ad.js").filterList, "https://lists.example/brave-firstparty.txt");
  assert.equal(check("ad.js").filterLine, 1);
  assert.equal(check("ad.js?except").shouldBlockStandard, false);
});

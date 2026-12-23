import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";
import { chromium, type BrowserContext, type Page } from "playwright";
import { buildFingerprintInitScriptV3, FINGERPRINT_V3_GLOBAL_KEY, type RawFingerprintSnapshotV3 } from "./v3/probes/fingerprint-probe";
import { sha256Hex } from "./sha256";
import { verifyReportV3Json } from "./v3/cli/formatters";
import { redactScanReportV3 } from "./v3/redaction";
import { closeSharedBrowserV3, scanSiteV3 } from "./v3/scanner";
import { CdpCookiesV3, MAX_V3_COOKIES } from "./v3/scanner/cdp-cookies";
import { validateReportEvidenceV3 } from "./v3/summary-evidence";
import type { CookieRecordV3, ScanPhaseName } from "./v3/schema";

test("cookie observations distinguish swapped writers while keeping setter identity uncertain", async t => {
  const seen: string[][] = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/receipt") {
      seen.push((req.headers.cookie ?? "").split(";").map(s => s.trim().split("=")[0]).sort());
      return res.writeHead(204).end();
    }
    if (req.url === "/reject") {
      return res.writeHead(204, { "Set-Cookie": "refused=secretMarker; Domain=invalid.example; Path=/" }).end();
    }
    if (req.url === "/redirect") {
      return res.writeHead(302, { Location: "/receipt", "Set-Cookie": "hop=secretMarker; Path=/" }).end();
    }
    const swap = req.url === "/swap";
    res.writeHead(200, { "Content-Type": "text/html",
      "Set-Cookie": (swap ? "bravo" : "alpha") + "=secretMarker; Path=/" });
    res.end(`<!doctype html><link rel="icon" href="data:,"><h1>Local bulletin</h1><script>
      document.cookie="${swap ? "alpha" : "bravo"}=secretMarker; Path=/";
      document.cookie="neverSaved=secretMarker; Domain=invalid.example; Path=/";
      document.cookie="removed=secretMarker; Path=/";
      document.cookie="removed=; Max-Age=0; Path=/";
      fetch("/reject").then(() => fetch("/redirect"));
    </script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await closeSharedBrowserV3();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  for (const swap of [false, true]) {
    const report = await scanSiteV3({
      url: `http://127.0.0.1:${address.port}/${swap ? "swap" : "base"}`,
      activeInputProbe: false, policyCheck: false, scrollCheck: false
    }, {
      allowLoopbackFixture: true, disableBrowserRetry: true, passiveDwellMs: 600,
      adblockEngine: { check: () => false, checkWithMethod: () => false },
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    });
    const arm = report.leadArm;
    const cookies = new Map(arm.cookies.map(c => [c.name, c]));
    const scripted = cookies.get(swap ? "alpha" : "bravo")!;
    const header = cookies.get(swap ? "bravo" : "alpha")!;
    assert.deepEqual(seen.at(-1), ["alpha", "bravo", "hop"]);
    assert.equal(cookies.size, 3);
    assert.equal(header.setVia, "unknown");
    assert.equal(scripted.setVia, "unknown");
    assert.deepEqual(header.observations, { responseId: arm.network.find(r => r.resourceType === "document")?.id });
    assert.deepEqual(scripted.observations, { scriptAttempt: true });
    assert.equal(cookies.get("hop")!.observations, undefined);
    assert.equal(arm.network.find(r => r.url.endsWith("/reject"))?.responseHeaders.blockedSetCookieCount, 1);
    assert.equal(arm.fingerprinting.find(f => f.kind === "document-cookie-writes")?.count, 4);
    const text = JSON.stringify(report);
    assert.doesNotMatch(text, /secretMarker|neverSaved|removed|refused/);
    assert.deepEqual(verifyReportV3Json(text).issues, []);
    assert.deepEqual(redactScanReportV3(report), report);
    const mustRefuse = (edit: (c: CookieRecordV3) => void) => {
      const copy = structuredClone(report);
      edit(copy.leadArm.cookies.find(c => c.name === header.name)!);
      assert.ok(validateReportEvidenceV3(copy).some(i => i.includes("observations")));
    };
    mustRefuse(c => { c.observations = { responseId: 12345678 }; });
    mustRefuse(c => { c.observations = { responseId: arm.network.find(r => r.url.endsWith("/reject"))!.id }; });
    mustRefuse(c => { c.partitionKey = "https://shop.example"; });
    mustRefuse(c => { Object.assign(c.observations!, { value: "forbidden" }); });
    mustRefuse(c => { Object.assign(c.observations!, { changedIn: "policy-check" }); });
    const legacy = structuredClone(report);
    legacy.provenance.scannerVersion = "sbl-v3.27.0";
    assert.ok(validateReportEvidenceV3(legacy).some(i => i.includes("observations")));
  }
  assert.equal(seen.length, 2);
});

test("value changes require the same cookie scope and no value or digest enters the record", async () => {
  let phase: ScanPhaseName = "passive-load";
  const item = { name: "alpha", domain: "shop.example", path: "/", value: "private-one", httpOnly: false, expires: -1 };
  const jar = [item, { ...item, path: "/other" }, { ...item, name: "bravo", domain: ".shop.example" }, { ...item, name: "" }];
  const reader = new CdpCookiesV3({
    context: { cookies: async () => jar } as unknown as BrowserContext,
    page: { url: () => "https://shop.example/" } as Page,
    firstPartyReg: "shop.example", get currentPhase() { return phase; }
  });
  await reader.snapshotPhase(phase, () => true);
  phase = "scroll-interaction";
  item.value = "private-two";
  jar[2].domain = "shop.example";
  jar[2].value = "private-two";
  await reader.snapshotPhase(phase, () => true);
  phase = "active-input";
  item.value = "private-one";
  const { cookies } = await reader.collect();
  assert.deepEqual(cookies.map(c => [c.phase, c.observations]), [
    ["passive-load", { changedIn: "scroll-interaction" }], ["passive-load", undefined],
    ["scroll-interaction", undefined], ["passive-load", undefined]
  ]);
  assert.equal(cookies[3].name, "[unnamed]");
  for (const value of ["private-one", "private-two"]) {
    assert.ok(!JSON.stringify(cookies).includes(value));
    assert.ok(!JSON.stringify(cookies).includes(sha256Hex(value)));
  }
});

test("document attempts disclose only currently readable token names and preserve ordinary setter behavior", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript({ content: buildFingerprintInitScriptV3() });
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Cookie check</title>" }));
  await page.goto("https://cookie.example/");
  const result = await page.evaluate(key => {
    let conversions = 0;
    let exposed = false;
    const original = String.prototype.slice;
    String.prototype.slice = function (...args: Parameters<typeof original>) {
      if (String(this).includes("valueMarker")) exposed = true;
      return original.apply(this, args);
    };
    document.cookie = "alpha=valueMarker; Path=/";
    document.cookie = "discarded=valueMarker; Path=/; Max-Age=0";
    document.cookie = "notHere=valueMarker; Domain=invalid.example";
    document.cookie = { toString: () => { conversions++; return "converted=valueMarker"; } } as unknown as string;
    const snapshot = (globalThis as unknown as Record<string, RawFingerprintSnapshotV3>)[key];
    const legacyInput = RegExp.input;
    String.prototype.slice = original;
    return { snapshot, exposed, conversions, legacyInput, converted: document.cookie.includes("converted=valueMarker") };
  }, FINGERPRINT_V3_GLOBAL_KEY);
  assert.equal(result.exposed, false);
  assert.ok(!result.legacyInput.includes("valueMarker"));
  assert.equal(result.conversions, 1);
  assert.equal(result.converted, true);
  const writes = result.snapshot.events.filter(e => e.api === "document.cookie.write");
  assert.equal(writes.length, 4);
  assert.deepEqual(writes.map(e => e.detail?.cookieName), ["alpha", undefined, undefined, undefined]);
  assert.doesNotMatch(JSON.stringify(result.snapshot), /valueMarker|discarded|notHere|converted/);
});

test("a changed, disappeared or truncated consent cookie cannot turn conflicting evidence into one decision", async () => {
  const cookie = { name: "CookieConsent", domain: "shop.example", path: "/", secure: true,
    value: "{stamp:'private',necessary:true,marketing:false,statistics:false}", httpOnly: false, expires: -1 };
  const second = { ...cookie, domain: ".shop.example", value: cookie.value.replaceAll("false", "true") };
  const read = (applicable: typeof cookie[], jar: typeof cookie[]) =>
    new CdpCookiesV3({
      context: { cookies: async (url?: string) => url ? applicable : jar } as unknown as BrowserContext,
      page: { url: () => "https://shop.example/" } as Page, firstPartyReg: "shop.example", currentPhase: "passive-load"
    }).collect();
  const stable = await read([cookie], [cookie]);
  assert.equal(stable.cmpCookiePageHostname, "shop.example");
  assert.equal(stable.rawCmpCookies[0].appliesToPage, true);
  const others = Array.from({ length: MAX_V3_COOKIES - 1 }, (_, i) => ({ ...cookie, domain: "vendor" + i + ".example" }));
  for (const result of [
    await read([cookie, second], [cookie, ...others, second]),
    await read([cookie, second], [cookie]),
    await read([cookie], [{ ...cookie, value: second.value }]),
    await read([cookie], [{ ...cookie, secure: false }])
  ]) {
    assert.equal(result.cmpCookiePageHostname, null);
    assert.equal(result.cookieReadSucceeded, true);
    assert.ok(result.rawCmpCookies.length <= MAX_V3_COOKIES);
    assert.doesNotMatch(JSON.stringify(result.cookies), /private|marketing/);
  }
});

test("a newly applicable sibling, navigation or lost page invalidates just the consent sample", async () => {
  const cookie = { name: "CookieConsent", domain: "shop.example", path: "/", secure: true,
    value: "{stamp:'private',necessary:true,marketing:false,statistics:false}", httpOnly: false, expires: -1 };
  const other = { ...cookie, domain: ".shop.example", value: cookie.value.replaceAll("false", "true") };
  for (const change of ["sibling", "navigation", "lost page", "other path"]) {
    let readJar = false;
    const page = { url: () => {
      if (readJar && change === "lost page") throw Error("page gone");
      return readJar && change === "navigation" ? "https://shop.example/other" : "https://shop.example/";
    } } as Page;
    const context = { cookies: async (url?: string) => {
      if (url) return readJar && change === "sibling" ? [cookie, other] : [cookie];
      readJar = true;
      return [cookie, change === "other path" ? { ...other, path: "/private" } : other];
    } } as unknown as BrowserContext;
    const result = await new CdpCookiesV3({
      context, page, firstPartyReg: "shop.example", currentPhase: "passive-load"
    }).collect();
    assert.equal(result.cookieReadSucceeded, true);
    assert.equal(result.cookies.length, 2);
    assert.equal(result.cmpCookiePageHostname, change === "other path" ? "shop.example" : null, change);
    assert.doesNotMatch(JSON.stringify(result.cookies), /private'|marketing/);
  }
});

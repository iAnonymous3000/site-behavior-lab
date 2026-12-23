import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { RUN_MODE_LABELS, RUN_MODE_UNAVAILABLE_NOTES, type RunMode } from "./run-mode-copy";
import {
  SCAN_PREFILL_MODES,
  heldRunModeOutcome,
  isScannableHostname,
  normalizeScanUrl,
  resolveScanPrefillNavigation,
  scanInspectHref,
  scanPrefillHref,
  scanScrollCheckHref
} from "./scan-prefill";

test("scan deep links keep target secrets out of every HTTP request URL", () => {
  const privateTarget = "https://example.com/account/settings?email=alice%40example.com&token=bearer-secret#receipt";
  const href = scanPrefillHref(privateTarget);
  assert.equal(href, "/#scan?url=https%3A%2F%2Fexample.com%2Faccount%2Fsettings");

  const browserUrl = new URL(href ?? "", "https://sitebehavior.org");
  assert.equal(browserUrl.search, "");
  const requestUrl = new URL(browserUrl);
  requestUrl.hash = "";
  assert.equal(requestUrl.toString(), "https://sitebehavior.org/");
  assert.doesNotMatch(browserUrl.toString(), /alice|bearer-secret|receipt/);
});

test("fragment prefills normalize the target and scrub browser history before use", () => {
  const navigation = resolveScanPrefillNavigation(
    "https://sitebehavior.org/#scan?url=https%3A%2F%2Fexample.com%2Faccount%3Ftoken%3Dbearer-secret%23receipt"
  );
  assert.deepEqual(navigation, {
    targetUrl: "https://example.com/account",
    mode: null,
    inspect: null,
    check: null,
    from: null,
    cleanHref: "https://sitebehavior.org/#scan",
    scrollToScan: true
  });
  assert.doesNotMatch(navigation?.cleanHref ?? "", /bearer-secret|receipt/);
});

test("legacy query prefills are removed without trusting their target", () => {
  const navigation = resolveScanPrefillNavigation(
    "https://sitebehavior.org/?campaign=research&url=https%3A%2F%2Fexample.com%2Faccount%3Ftoken%3Dbearer-secret#scan"
  );
  assert.deepEqual(navigation, {
    targetUrl: null,
    mode: null,
    inspect: null,
    check: null,
    from: null,
    cleanHref: "https://sitebehavior.org/?campaign=research#scan",
    scrollToScan: true
  });
  assert.doesNotMatch(navigation?.cleanHref ?? "", /url=|bearer-secret/);
});

test("malformed fragment prefills are scrubbed and never reach form state", () => {
  const navigation = resolveScanPrefillNavigation(
    "https://sitebehavior.org/#scan?url=https%3A%2F%2Fexample.com%2Faccount&token=bearer-secret"
  );
  assert.deepEqual(navigation, {
    targetUrl: null,
    mode: null,
    inspect: null,
    check: null,
    from: null,
    cleanHref: "https://sitebehavior.org/#scan",
    scrollToScan: true
  });
});

test("a scan link may ask for one of the form's comparison modes beside its target", () => {
  const target = "https://example.com/account?token=bearer-secret#receipt";
  for (const mode of ["gpc", "shields", "consent"] as const) {
    const href = scanPrefillHref(target, mode);
    assert.equal(href, `/#scan?url=https%3A%2F%2Fexample.com%2Faccount&mode=${mode}`);
    // Minted links round-trip, and the address keeps neither the target nor the mode.
    assert.deepEqual(resolveScanPrefillNavigation(new URL(href ?? "", "https://sitebehavior.org").toString()), {
      targetUrl: "https://example.com/account",
      mode,
      inspect: null,
      check: null,
      from: null,
      cleanHref: "https://sitebehavior.org/#scan",
      scrollToScan: true
    });
  }
  // Key order does not matter.
  assert.equal(
    resolveScanPrefillNavigation("https://sitebehavior.org/#scan?mode=shields&url=https%3A%2F%2Fexample.com%2F")?.mode,
    "shields"
  );
  // No mode asked, none given: the link behaves exactly as a target-only link.
  assert.equal(scanPrefillHref(target), "/#scan?url=https%3A%2F%2Fexample.com%2Faccount");
  assert.equal(scanPrefillHref("not a url", "shields"), null);
});

test("the modes a scan link may ask for are exactly the form's comparison modes", () => {
  assert.deepEqual(
    Object.keys(SCAN_PREFILL_MODES).sort(),
    (Object.keys(RUN_MODE_LABELS) as RunMode[]).filter((mode) => mode !== "single").sort()
  );
  assert.deepEqual(Object.keys(SCAN_PREFILL_MODES).sort(), Object.keys(RUN_MODE_UNAVAILABLE_NOTES).sort());
});

test("any other mode, key or repetition refuses the whole link, target included, and is scrubbed", () => {
  const url = "url=https%3A%2F%2Fexample.com%2F";
  for (const fragment of [
    `${url}&mode=blocker`,
    `${url}&mode=single`,
    `${url}&mode=Shields`,
    `${url}&mode=`,
    `${url}&mode=__proto__`,
    `${url}&mode=shields&mode=gpc`,
    `${url}&mode=shields&mode=shields`,
    `${url}&${url}&mode=shields`,
    `${url}&mode=shields&token=bearer-secret`,
    `${url}&modes=shields`,
    "mode=shields"
  ]) {
    assert.deepEqual(
      resolveScanPrefillNavigation(`https://sitebehavior.org/#scan?${fragment}`),
      { targetUrl: null, mode: null, inspect: null, check: null, from: null, cleanHref: "https://sitebehavior.org/#scan", scrollToScan: true },
      fragment
    );
  }
  // A mode beside a target the form refuses is dropped with it.
  assert.deepEqual(
    resolveScanPrefillNavigation("https://sitebehavior.org/#scan?url=javascript%3Aalert(1)&mode=shields"),
    { targetUrl: null, mode: null, inspect: null, check: null, from: null, cleanHref: "https://sitebehavior.org/#scan", scrollToScan: true }
  );
});

// A share report id in the form the share's own address shows it.
const EARLIER_RESULT = "20261022-0123456789abcdef0123456789abcdef";

test("a follow-up's scan link may name the result it came from beside its mode", () => {
  const target = "https://example.com/account?token=bearer-secret#receipt";
  for (const mode of ["gpc", "shields", "consent"] as const) {
    const href = scanPrefillHref(target, mode, EARLIER_RESULT);
    assert.equal(href, `/#scan?url=https%3A%2F%2Fexample.com%2Faccount&mode=${mode}&from=${EARLIER_RESULT}`);
    // Minted links round-trip, and the address keeps none of the three.
    assert.deepEqual(resolveScanPrefillNavigation(new URL(href ?? "", "https://sitebehavior.org").toString()), {
      targetUrl: "https://example.com/account",
      mode,
      inspect: null,
      check: null,
      from: EARLIER_RESULT,
      cleanHref: "https://sitebehavior.org/#scan",
      scrollToScan: true
    });
  }
  // Key order does not matter.
  for (const fragment of [
    `from=${EARLIER_RESULT}&url=https%3A%2F%2Fexample.com%2F&mode=shields`,
    `mode=shields&from=${EARLIER_RESULT}&url=https%3A%2F%2Fexample.com%2F`
  ]) {
    const navigation = resolveScanPrefillNavigation(`https://sitebehavior.org/#scan?${fragment}`);
    assert.deepEqual([navigation?.targetUrl, navigation?.mode, navigation?.from], ["https://example.com/", "shields", EARLIER_RESULT], fragment);
  }
  // Without an id, or without a mode, the minted link is exactly the one it
  // was, and the builder never mints an id the parser would refuse.
  assert.equal(scanPrefillHref(target, "shields", null), "/#scan?url=https%3A%2F%2Fexample.com%2Faccount&mode=shields");
  assert.equal(scanPrefillHref(target, "shields"), "/#scan?url=https%3A%2F%2Fexample.com%2Faccount&mode=shields");
  assert.equal(scanPrefillHref(target, undefined, EARLIER_RESULT), "/#scan?url=https%3A%2F%2Fexample.com%2Faccount");
  for (const malformed of ["", EARLIER_RESULT.toUpperCase(), `${EARLIER_RESULT}\n`, `/reports/${EARLIER_RESULT}`, "20261022-0123", "__proto__"]) {
    assert.equal(
      scanPrefillHref(target, "shields", malformed),
      "/#scan?url=https%3A%2F%2Fexample.com%2Faccount&mode=shields",
      JSON.stringify(malformed)
    );
  }
  assert.equal(scanPrefillHref("not a url", "shields", EARLIER_RESULT), null);
});

test("a from the form cannot use refuses the whole link, target and mode included, and is scrubbed", () => {
  const url = "url=https%3A%2F%2Fexample.com%2F";
  const from = `from=${EARLIER_RESULT}`;
  for (const fragment of [
    // Only beside a mode.
    from,
    `${url}&${from}`,
    `mode=shields&${from}`,
    `${url}&mode=blocker&${from}`,
    `${url}&mode=shields&mode=gpc&${from}`,
    // Only one, and only a share report id exactly as its address shows it.
    `${url}&mode=shields&${from}&${from}`,
    `${url}&mode=shields&${from}&from=20261021-ffffffffffffffffffffffffffffffff`,
    `${url}&mode=shields&from=`,
    `${url}&mode=shields&from`,
    `${url}&mode=shields&from=${EARLIER_RESULT.toUpperCase()}`,
    `${url}&mode=shields&from=${EARLIER_RESULT}%0A`,
    `${url}&mode=shields&from=%20${EARLIER_RESULT}`,
    `${url}&mode=shields&from=${EARLIER_RESULT.slice(0, -1)}`,
    `${url}&mode=shields&from=${EARLIER_RESULT}0`,
    `${url}&mode=shields&from=x${EARLIER_RESULT}`,
    `${url}&mode=shields&from=%2Freports%2F${EARLIER_RESULT}`,
    `${url}&mode=shields&from=__proto__`,
    // Any other key still refuses it.
    `${url}&mode=shields&${from}&token=bearer-secret`,
    `${url}&mode=shields&froms=${EARLIER_RESULT}`
  ]) {
    assert.deepEqual(
      resolveScanPrefillNavigation(`https://sitebehavior.org/#scan?${fragment}`),
      { targetUrl: null, mode: null, inspect: null, check: null, from: null, cleanHref: "https://sitebehavior.org/#scan", scrollToScan: true },
      fragment
    );
  }
  // A from beside a target the form refuses is dropped with it.
  assert.deepEqual(
    resolveScanPrefillNavigation(`https://sitebehavior.org/#scan?url=javascript%3Aalert(1)&mode=shields&${from}`),
    { targetUrl: null, mode: null, inspect: null, check: null, from: null, cleanHref: "https://sitebehavior.org/#scan", scrollToScan: true }
  );
});

// A third-party row's published address, query dropped, as its link names it.
const INSPECTED = "https://pixel.example.net/{seg}";
const INSPECTED_PARAM = "inspect=https%3A%2F%2Fpixel.example.net%2F%7Bseg%7D";

test("an inspection link names the page and one published address, and the result it came from", () => {
  const page = "https://www.example.com/?utm=secret#frag";
  const href = scanInspectHref(page, INSPECTED, EARLIER_RESULT);
  assert.equal(href, `/#scan?url=https%3A%2F%2Fwww.example.com%2F&${INSPECTED_PARAM}&from=${EARLIER_RESULT}`);
  // Minted links round-trip, and the address bar keeps none of it.
  assert.deepEqual(resolveScanPrefillNavigation(new URL(href ?? "", "https://sitebehavior.org").toString()), {
    targetUrl: "https://www.example.com/",
    mode: null,
    inspect: INSPECTED,
    check: null,
    from: EARLIER_RESULT,
    cleanHref: "https://sitebehavior.org/#scan",
    scrollToScan: true
  });
  // Without a share, the link names no result; key order does not matter.
  assert.equal(scanInspectHref(page, INSPECTED), `/#scan?url=https%3A%2F%2Fwww.example.com%2F&${INSPECTED_PARAM}`);
  assert.equal(scanInspectHref(page, INSPECTED, "not-an-id"), `/#scan?url=https%3A%2F%2Fwww.example.com%2F&${INSPECTED_PARAM}`);
  for (const fragment of [
    `${INSPECTED_PARAM}&url=https%3A%2F%2Fwww.example.com%2F`,
    `from=${EARLIER_RESULT}&${INSPECTED_PARAM}&url=https%3A%2F%2Fwww.example.com%2F`
  ]) {
    assert.equal(resolveScanPrefillNavigation(`https://sitebehavior.org/#scan?${fragment}`)?.inspect, INSPECTED, fragment);
  }
  // The builder never mints a link the form would refuse.
  assert.equal(scanInspectHref("not a url", INSPECTED), null);
  for (const address of [`${INSPECTED}?id=`, "https://pixel.example.net/p.gif", "{invalid-url}", ""]) {
    assert.equal(scanInspectHref(page, address), null, address);
  }
});

test("an inspection the form cannot use refuses the whole link, target included, and is scrubbed", () => {
  const url = "url=https%3A%2F%2Fwww.example.com%2F";
  const refused = { targetUrl: null, mode: null, inspect: null, check: null, from: null, cleanHref: "https://sitebehavior.org/#scan", scrollToScan: true };
  for (const fragment of [
    // Never alone, and never beside a mode: an inspection is never a comparison.
    INSPECTED_PARAM,
    `${url}&${INSPECTED_PARAM}&mode=shields`,
    `mode=gpc&${url}&${INSPECTED_PARAM}`,
    // One value, exactly a published address.
    `${url}&${INSPECTED_PARAM}&${INSPECTED_PARAM}`,
    `${url}&inspect=`,
    `${url}&inspect`,
    `${url}&inspect=${encodeURIComponent("https://pixel.example.net/p.gif")}`,
    `${url}&inspect=${encodeURIComponent(`${INSPECTED}?id=`)}`,
    `${url}&inspect=${encodeURIComponent(`${INSPECTED}#x`)}`,
    `${url}&inspect=${encodeURIComponent("https://pixel.example.net:8443/{seg}")}`,
    `${url}&inspect=${encodeURIComponent("https://PIXEL.example.net/{seg}")}`,
    `${url}&inspect=${encodeURIComponent("https://203.0.113.9/{seg}")}`,
    `${url}&inspect=${encodeURIComponent("javascript://pixel.example.net/{seg}")}`,
    `${url}&inspect=${encodeURIComponent(`${INSPECTED}/{seg}/{seg}/{seg}/{seg}/{seg}/{seg}`)}`,
    `${url}&inspect=${encodeURIComponent(`https://cdn.example.net/${"a".repeat(600)}`)}`,
    `${url}&inspect=__proto__`,
    // A from the form cannot use refuses it too, and any other key.
    `${url}&${INSPECTED_PARAM}&from=`,
    `${url}&${INSPECTED_PARAM}&from=${EARLIER_RESULT.toUpperCase()}`,
    `${url}&${INSPECTED_PARAM}&token=bearer-secret`,
    `${url}&inspects=${encodeURIComponent(INSPECTED)}`
  ]) {
    assert.deepEqual(resolveScanPrefillNavigation(`https://sitebehavior.org/#scan?${fragment}`), refused, fragment);
  }
  // An inspection beside a target the form refuses is dropped with it.
  assert.deepEqual(
    resolveScanPrefillNavigation(`https://sitebehavior.org/#scan?url=javascript%3Aalert(1)&${INSPECTED_PARAM}`),
    refused
  );
});

test("a requested mode is held while health is pending, then selected if offered, else Single", () => {
  const none = { gpc: false, shields: false, consent: false };
  for (const requested of ["gpc", "shields", "consent"] as const) {
    const offered = { ...none, [requested]: true };
    // Pending: nothing is offered or refused yet, even by a build that offers it.
    assert.equal(heldRunModeOutcome({ requested, awaitingScannerHealth: true, offered }), "hold", requested);
    assert.equal(heldRunModeOutcome({ requested, awaitingScannerHealth: true, offered: none }), "hold", requested);
    assert.equal(heldRunModeOutcome({ requested, awaitingScannerHealth: false, offered }), "select", requested);
    // Another comparison being offered does not stand in for the one asked for.
    const others = { gpc: true, shields: true, consent: true, [requested]: false };
    assert.equal(heldRunModeOutcome({ requested, awaitingScannerHealth: false, offered: others }), "single", requested);
  }
});

test("scan URL normalization preserves route intent while stripping private data", () => {
  assert.equal(normalizeScanUrl("example.com/account?token=secret#receipt"), "https://example.com/account");
  assert.equal(normalizeScanUrl("https://exa mple.com/account?token=secret#receipt"), null);
  assert.equal(normalizeScanUrl("   "), null);
});

/**
 * These cases used to pass here for the wrong reason. This module runs in the browser,
 * and rejection used to depend on `new URL()` throwing: Node throws on a space in the
 * authority, Chromium percent-encodes it and returns `https://not%20a%20url/`. So the
 * suite was green while a visitor who typed a space got no validation error, had their
 * text silently rewritten to a percent-encoded string, and spent a real scan request on
 * it. Assert on the shapes Chromium salvages, which Node never produced.
 *
 * NOTE the split below. Feeding raw-space input to normalizeScanUrl under Node proves
 * almost nothing, because Node throws in the parser and the hostname predicate never
 * runs: this suite stayed green when the percent guard was deleted. The hostname cases
 * therefore go straight to isScannableHostname with the exact strings Chromium's parser
 * produces, so the Chromium-only branch is actually exercised here.
 */
test("hostnames Chromium salvages from malformed input are refused", () => {
  // These are Chromium's real outputs for "not a url", "ex ample.com", "hello world",
  // "a b c d" and "my notes about example". Node never produces them, so asserting on
  // normalizeScanUrl alone cannot reach this branch.
  for (const hostname of [
    "not%20a%20url",
    "ex%20ample.com",
    "hello%20world",
    "a%20b%20c%20d",
    "my%20notes%20about%20example"
  ]) {
    assert.equal(isScannableHostname(hostname), false, hostname);
  }
  // And the same predicate still accepts every real target shape.
  for (const hostname of ["example.com", "xn--mnchen-3ya.de", "sub.example.co.uk", "example.com."]) {
    assert.equal(isScannableHostname(hostname), true, hostname);
  }
  for (const hostname of ["", "example", "localhost", "[::1]", "[2606:4700:4700::1111]", "my_site.pages.dev", "127.0.0.1", "10.0.0.12", "site.local", "x.INTERNAL.", "sub.localhost", "a..b", ".example.com"]) {
    assert.equal(isScannableHostname(hostname), false, hostname);
  }
});

test("targets Chromium salvages instead of rejecting are still refused", () => {
  for (const input of [
    "not a url",
    "hello world",
    "my notes about example",
    "ex ample.com",
    "a b c d"
  ]) {
    assert.equal(normalizeScanUrl(input), null, input);
  }
  // Pre-encoded input reaches the hostname predicate under Node too, so this one case
  // does fail if the percent guard is removed.
  assert.equal(normalizeScanUrl("https://ex%20ample.com/account"), null);
  assert.equal(normalizeScanUrl("https://not%20a%20url/"), null);
  // Single-label and empty-label hosts are not scannable public targets either.
  assert.equal(normalizeScanUrl("example"), null);
  assert.equal(normalizeScanUrl("localhost"), null);
  assert.equal(normalizeScanUrl("a..b"), null);
  assert.equal(normalizeScanUrl(".example.com"), null);
  // Non-http schemes never reach the scanner.
  assert.equal(normalizeScanUrl("javascript:alert(1)"), null);
  assert.equal(normalizeScanUrl("file:///etc/passwd"), null);
  // Real targets still normalize, including IDN, ports, and a trailing root dot.
  assert.equal(normalizeScanUrl("EXAMPLE.COM"), "https://example.com/");
  assert.equal(normalizeScanUrl("münchen.de"), "https://xn--mnchen-3ya.de/");
  assert.equal(normalizeScanUrl("http://example.com:8080/path?q=1#f"), "http://example.com:8080/path");
  assert.equal(normalizeScanUrl("example.com."), "https://example.com./");
});

test("all scan-prefill producers use the fragment-only helper", () => {
  const root = process.cwd();
  const runtime = readFileSync(path.join(root, "app", "_hooks", "use-scan-runtime.ts"), "utf8");
  const trust = readFileSync(path.join(root, "lib", "report-trust.ts"), "utf8");
  const profile = readFileSync(path.join(root, "app", "sites", "[domain]", "page.tsx"), "utf8");

  assert.doesNotMatch(runtime, /new URLSearchParams\(window\.location\.search\)\.get\("url"\)/);
  assert.match(runtime, /resolveScanPrefillNavigation\(window\.location\.href\)/);
  assert.match(runtime, /history\.replaceState/);
  assert.match(trust, /scanPrefillHref\(exactTarget\)/);
  assert.match(profile, /scanPrefillHref\(rescanUrl\)/);
  assert.doesNotMatch(`${trust}\n${profile}`, /`\/\?url=/);
});

test("a check link names the page and the after-scrolling check, and the result it came from", () => {
  const page = "https://www.example.com/?utm=secret#frag";
  const href = scanScrollCheckHref(page, EARLIER_RESULT);
  assert.equal(href, `/#scan?url=https%3A%2F%2Fwww.example.com%2F&check=scroll&from=${EARLIER_RESULT}`);
  // Minted links round-trip, and the address bar keeps none of it.
  assert.deepEqual(resolveScanPrefillNavigation(new URL(href ?? "", "https://sitebehavior.org").toString()), {
    targetUrl: "https://www.example.com/",
    mode: null,
    inspect: null,
    check: "scroll",
    from: EARLIER_RESULT,
    cleanHref: "https://sitebehavior.org/#scan",
    scrollToScan: true
  });
  // Without a share, the link names no result; key order does not matter.
  assert.equal(scanScrollCheckHref(page), "/#scan?url=https%3A%2F%2Fwww.example.com%2F&check=scroll");
  assert.equal(scanScrollCheckHref(page, "not-an-id"), "/#scan?url=https%3A%2F%2Fwww.example.com%2F&check=scroll");
  for (const fragment of [
    "check=scroll&url=https%3A%2F%2Fwww.example.com%2F",
    `from=${EARLIER_RESULT}&check=scroll&url=https%3A%2F%2Fwww.example.com%2F`
  ]) {
    assert.equal(resolveScanPrefillNavigation(`https://sitebehavior.org/#scan?${fragment}`)?.check, "scroll", fragment);
  }
  // The builder never mints a link the form would refuse.
  assert.equal(scanScrollCheckHref("not a url"), null);
  assert.equal(scanScrollCheckHref("javascript:alert(1)"), null);
});

test("a check the form cannot use refuses the whole link, target included, and is scrubbed", () => {
  const url = "url=https%3A%2F%2Fwww.example.com%2F";
  const refused = { targetUrl: null, mode: null, inspect: null, check: null, from: null, cleanHref: "https://sitebehavior.org/#scan", scrollToScan: true };
  for (const fragment of [
    // Never alone, and never beside a mode or an inspection: a check is one single visit.
    "check=scroll",
    `${url}&check=scroll&mode=shields`,
    `mode=gpc&${url}&check=scroll`,
    `${url}&check=scroll&inspect=${encodeURIComponent("https://pixel.example.net/{seg}")}`,
    // One value, exactly "scroll".
    `${url}&check=scroll&check=scroll`,
    `${url}&check=`,
    `${url}&check`,
    `${url}&check=Scroll`,
    `${url}&check=zoom`,
    `${url}&check=scroll%20`,
    // A from the form cannot use refuses it too, and any other key.
    `${url}&check=scroll&from=`,
    `${url}&check=scroll&from=${EARLIER_RESULT.toUpperCase()}`,
    `${url}&check=scroll&token=bearer-secret`,
    `${url}&checks=scroll`
  ]) {
    assert.deepEqual(resolveScanPrefillNavigation(`https://sitebehavior.org/#scan?${fragment}`), refused, fragment);
  }
  // A check beside a target the form refuses is dropped with it.
  assert.deepEqual(resolveScanPrefillNavigation("https://sitebehavior.org/#scan?url=javascript%3Aalert(1)&check=scroll"), refused);
});

test("both deployment front doors suppress referrers and landing-page caching", () => {
  const root = process.cwd();
  const nextConfig = readFileSync(path.join(root, "next.config.mjs"), "utf8");
  const pagesHeaders = readFileSync(path.join(root, "public", "_headers"), "utf8");

  assert.match(nextConfig, /\{ key: "Referrer-Policy", value: "no-referrer" \}/);
  assert.match(nextConfig, /source: "\/",\s+headers: noStoreHeaders/);
  assert.match(pagesHeaders, /Referrer-Policy: no-referrer/);
  assert.match(pagesHeaders, /\n\/\n  Cache-Control: no-store/);
});

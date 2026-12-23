import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { closeSharedBrowserV3, scanSiteV3, type ScanRequestV3, type ScanSiteV3Deps } from "./v3/scanner";

// Only scripted, local actions. The HTTP receiver supplies the observations
// independently of CDP, the report, detector helpers and the public corpus.
type Receipt = { host: string; path: string; method: string; body: string; hasQuery?: true; gpc?: string };
type Reply = { isolate?: boolean; status?: number; script?: string; html?: string; location?: string };

after(closeSharedBrowserV3);

async function visit(
  t: TestContext,
  options: Omit<ScanRequestV3, "url">,
  html: (port: number) => string,
  reply?: (path: string, port: number) => Reply | undefined,
  expectedGap?: string,
  filter?: ScanSiteV3Deps["adblockEngine"]
) {
  const receipts: Receipt[] = [];
  let port: number;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    let body = "";
    req.setEncoding("utf8").on("data", chunk => { body += chunk; });
    req.on("end", () => {
      receipts.push({ host: url.hostname, path: url.pathname, method: req.method!, body, ...(url.search ? { hasQuery: true as const } : {}), gpc: req.headers["sec-gpc"]?.toString() });
      res.setHeader("Cache-Control", "no-store");
      if (url.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><title>Local shop</title><link rel="icon" href="data:,">
          <h1>Local shop</h1>${html(port)}`);
        return;
      }
      const response = reply?.(url.pathname, port);
      if (response?.isolate) res.setHeader("Origin-Agent-Cluster", "?1");
      if (response?.html) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(response.html);
        return;
      }
      if (response?.location) res.setHeader("Location", response.location);
      if (response?.script) res.setHeader("Content-Type", "application/javascript");
      res.writeHead(response?.status ?? (response?.script ? 200 : 204)).end(response?.script);
    });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  port = address.port;
  const { AdblockEngine } = createRequire(__filename)(
    path.join(process.cwd(), "lib/adblock-wasm/sbl_adblock_wasm.js")
  ) as typeof import("./adblock-wasm/sbl_adblock_wasm");
  const engine = AdblockEngine.newWithDebug("/fixture-reader.js$script\n/local-replacement.js$script,redirect=noopjs\n/unsupported-replacement.js$script,redirect=script-fetch.js\n/only-suggest.js$script,redirect-rule=noop.js");
  t.after(() => engine.free());
  const report = await scanSiteV3(
    { url: `http://127.0.0.1:${port}/`, scrollCheck: false, activeInputProbe: false, policyCheck: false, ...options },
    {
      allowLoopbackFixture: true, passiveDwellMs: 500, inputDwellMs: 750, adblockEngine: filter ?? engine,
      resolveCnameChain: async () => ({ chain: [], terminated: true })
    }
  );
  const arm = report.leadArm;
  assert.equal(arm.loadOutcome, "ok");
  if (expectedGap) {
    for (const name of ["network", "websockets", "beacons", "cname"] as const) {
      if (name === "websockets" && ["route-outcome-unresolved", "request-cap-reached"].includes(expectedGap)) continue;
      assert.equal(arm.probes[name].status, "partial", name);
      assert.equal(arm.probes[name].reason, expectedGap, name);
    }
  } else assert.equal(arm.probes.network.status, "complete");
  return { arm, receipts, report };
}

test("an inherited srcdoc and the first instruction of a worker contribute independent v3 signals", async t => {
  const { arm, receipts } = await visit(t, {}, () => `
    <iframe srcdoc="<script>navigator.userAgentData.getHighEntropyValues(['model']);</script>"></iframe>
    <script>window.w = new Worker('/first.js')</script>`,
  path => path === "/first.js" ? { script: `
    navigator.userAgentData.getHighEntropyValues(["architecture"]);
    fetch("/worker-alive");
    self.onmessage = () => {};
  ` } : undefined);
  assert.ok(receipts.some(r => r.path === "/worker-alive"));
  const hints = arm.fingerprinting.find(f => f.kind === "client-hints-high-entropy");
  assert.deepEqual(hints?.evidence?.requestedHints, ["architecture", "model"]);
  assert.deepEqual(hints?.realms?.slice().sort(), ["dedicated-worker", "iframe"]);
  assert.equal(arm.probes.fingerprinting.status, "complete");
});

test("a dedicated worker that ends before the supplemental read cannot prove a clean visit", async t => {
  const { arm, receipts } = await visit(t, {}, () => `
    <script>new Worker('/short.js').onmessage = () => fetch('/worker-finished');</script>`,
  path => path === "/short.js" ? { script: `postMessage(1); self.close()` } : undefined);
  assert.ok(receipts.some(r => r.path === "/worker-finished"));
  assert.equal(arm.probes.fingerprinting.status, "partial");
  assert.equal(arm.probes.fingerprinting.reason, "worker-fingerprinting-unobserved");
});

test("POST redirect methods and a one-character near match agree with receiver bytes", async t => {
  const { receipts, arm, report } = await visit(t, { activeInputProbe: true }, port => `
    <input type="text" name="contact">
    <script>
      document.querySelector("input").addEventListener("input", event => {
        const value = event.target.value;
        const post = (url, body) => fetch(url, { method: "POST", mode: "no-cors", body });
        post("/preserve", value);
        post("/replace", value);
        post("http://near.localhost:${port}/near", value.slice(0, -1) + "!");
      }, { once: true });
    </script>`, (url, port) => {
      if (url === "/preserve") return { status: 307, location: `http://kept.localhost:${port}/received` };
      if (url === "/replace") return { status: 303, location: `http://empty.localhost:${port}/received` };
    });
  const original = receipts.find(r => r.path === "/preserve")!.body;
  assert.match(original, /^sblcanary[0-9a-f]{16}$/);
  assert.equal(receipts.find(r => r.path === "/replace")!.body, original);
  const deliveries = receipts.filter(r => r.host !== "127.0.0.1").sort((a, b) => a.host.localeCompare(b.host));
  assert.deepEqual(deliveries.map(r => [r.host, r.method, r.body]), [
    ["empty.localhost", "GET", ""],
    ["kept.localhost", "POST", original],
    ["near.localhost", "POST", original.slice(0, -1) + "!"]
  ]);
  assert.equal(arm.keystrokes.fieldsTyped, 1);
  assert.equal(arm.probes.keystrokes.status, "complete");
  assert.deepEqual(arm.keystrokes.leaks.map(l => [l.domain, l.transport]), [["kept.localhost", "http-body"]]);
  assert.equal(arm.summary.keystrokeLeaksCount, 1);
  assert.equal(arm.summary.thirdPartyRequests, 3);
  assert.equal(arm.summary.thirdPartyDomains, 3);
  for (const [host, firstHop] of [["kept.localhost", "/preserve"], ["empty.localhost", "/replace"]]) {
    const row = arm.network.find(r => r.domain === host)!;
    assert.equal(row.method, deliveries.find(r => r.host === host)!.method);
    assert.deepEqual(row.redirectChain.map(hop => new URL(hop).pathname), [firstHop]);
  }
  assert.ok(!JSON.stringify(report).includes(original));
});

const cookieDialog = `<section role="dialog"><p>We use cookies for analytics.</p>
  <button onclick="fetch('/accept-cookies')">Accept all</button>
  <button onclick="fetch('/reject-cookies')">Reject all</button>
</section>`;
const invitations = `<section role="dialog"><p>Pending friend requests</p>
  <button onclick="fetch('/accept-invitations')">Accept all</button>
  <button onclick="fetch('/reject-invitations')">Reject all</button>
</section>`;
const footerSettings = `<footer><button class="cookie-setting-link" onclick="fetch('/settings')">Cookie settings</button></footer>`;

for (const [mode, kind, incidental, expected] of [
  ["accept-all", "settings link", '<a href="/choices">Cookie settings</a>', "/accept-cookies"],
  ["reject-all", "privacy link", '<a href="/choices">Your privacy choices</a>', "/reject-cookies"],
  ["reject-all", "settings button", '<button onclick="fetch(\'/settings\')">Manage cookies</button>', "/reject-cookies"]
] as const) {
  test(`an incidental ${kind} cannot authorize invitation clicks`, async t => {
    const { receipts, arm } = await visit(t, { consentMode: mode }, () =>
      invitations.replace("</section>", `<footer>${incidental}</footer></section>`) + cookieDialog);
    assert.deepEqual(receipts.map(r => r.path), ["/", expected]);
    assert.equal(arm.consent.interaction.layer, 1);
    assert.equal(arm.probes.consent.status, "complete");
  });
}

test("a CSS-hidden menu inside a cookie dialog cannot mask a visible refusal", async t => {
  const { arm, receipts } = await visit(t, { consentMode: "reject-all" }, () =>
    cookieDialog.replace("<p>", `<div style="display:none">${"<button>item</button>".repeat(210)}</div><p>`));
  assert.deepEqual(receipts.map(r => r.path), ["/", "/reject-cookies"]);
  assert.equal(arm.probes.consent.status, "complete");
});

test("incomplete dialog text cannot establish a missing consent choice", async t => {
  const { arm, receipts } = await visit(t, { consentMode: "reject-all" }, () =>
    cookieDialog.replace("<p>", "<p>" + "word ".repeat(121)));
  assert.deepEqual(receipts.map(r => r.path), ["/"]);
  assert.deepEqual(arm.probes.consent, { status: "partial", reason: "consent-control-limit" });
});

test("an incidental cookie link alone cannot establish an invitation dialog as consent", async t => {
  const { receipts, arm } = await visit(t, { consentMode: "reject-all" }, () =>
    invitations.replace("</section>", '<a href="/choices">Cookie settings</a></section>'));
  assert.deepEqual(receipts.map(r => r.path), ["/"]);
  assert.equal(arm.consent.banner.detected, false);
  assert.equal(arm.consent.interaction.clicked, false);
});

test("a settings button cannot authorize a rerendered invitation control", async t => {
  const { receipts, arm } = await visit(t, { consentMode: "reject-all" }, () =>
    invitations.replace("</section>", `<button onclick="fetch('/settings'); const first = document.querySelector('section');
      first.innerHTML = first.innerHTML">Cookie settings</button></section>`));
  assert.deepEqual(receipts.map(r => r.path), ["/", "/settings"]);
  assert.equal(arm.consent.interaction.clicked, false);
  assert.equal(arm.consent.banner.hasFirstLayerReject, false);
});

for (const layer of [1, 2]) {
  test(`hidden navigation cannot consume the consent search on layer ${layer}`, async t => {
    const menu = `<nav hidden>${"<button>Open item</button>".repeat(220)}</nav>`;
    const settings = `<button aria-controls="panel" onclick="fetch('/settings'); document.getElementById('panel').hidden=false">
      Cookie settings</button>`;
    const { receipts, arm } = await visit(t, { consentMode: "reject-all" }, () => menu + (layer === 1 ? cookieDialog :
      `<section role="dialog">We use cookies. ${settings}</section>
       <section hidden id="panel"><button onclick="fetch('/reject-cookies')">Reject all</button></section>`));
    assert.deepEqual(receipts.map(r => r.path), layer === 1 ? ["/", "/reject-cookies"] : ["/", "/settings", "/reject-cookies"]);
    assert.equal(arm.probes.consent.status, "complete");
    assert.equal(arm.consent.interaction.layer, layer);
  });

  test(`exhausting the consent control budget on layer ${layer} leaves partial evidence`, async t => {
    const controls = "<button>Open item</button>".repeat(layer === 1 ? 201 : 151);
    const { receipts, arm } = await visit(t, { consentMode: "reject-all" }, () => layer === 1
      ? `<section role="dialog">Cookie choices ${controls}</section>`
      : `<section role="dialog">Cookie choices
          <button aria-controls="details" onclick="fetch('/settings'); document.getElementById('details').hidden=false">Settings</button>
        </section><section hidden id="details">${controls}</section>`);
    assert.deepEqual(receipts.map(r => r.path), layer === 1 ? ["/"] : ["/", "/settings"]);
    assert.deepEqual(arm.probes.consent, { status: "partial", reason: "consent-control-limit" });
    assert.equal(arm.consent.interaction.clicked, false);
    assert.equal(arm.consent.banner.secondLayerRejectDetected, undefined);
  });
}

for (const placement of ["page", "iframe"] as const) {
  for (const consentMode of ["accept-all", "reject-all", "observe"] as const) {
    test(`footer settings do not mask consent choices on the ${placement}: ${consentMode}`, async t => {
      const framed = placement === "iframe";
      const { receipts, arm } = await visit(t, { consentMode }, () => `
        ${invitations}
        ${framed ? '<iframe src="/choices"></iframe>' : cookieDialog}
        ${footerSettings}`,
        url => url === "/choices" ? { html: cookieDialog } : undefined);
      const clicked = consentMode !== "observe";
      const accept = consentMode === "accept-all";
      const expected = framed ? ["/", "/choices"] : ["/"];
      if (clicked) expected.push(accept ? "/accept-cookies" : "/reject-cookies");
      assert.deepEqual(receipts.map(r => r.path), expected);
      const { banner, interaction, verification } = arm.consent;
      assert.equal(arm.probes.consent.status, "complete");
      assert.equal(banner.detected, true);
      assert.equal(banner.cmp, null);
      assert.equal(banner.hasFirstLayerAccept, true);
      assert.equal(banner.hasFirstLayerReject, true);
      assert.equal(interaction.clicked, clicked);
      assert.equal(interaction.layer, clicked ? 1 : null);
      assert.equal(interaction.matchedText, clicked ? (accept ? "Accept all" : "Reject all") : undefined);
      assert.equal(interaction.frameUrl && new URL(interaction.frameUrl).pathname, framed && clicked ? "/choices" : undefined);
      assert.notEqual(verification.consistency, "verified");
    });
  }
}

test("a nested frame's first-layer refusal takes precedence over settings in its parent", async t => {
  const { receipts, arm } = await visit(t, { consentMode: "reject-all" },
    () => `${invitations}<iframe src="/wrapper" width="520" height="320"></iframe>`,
    url => {
      if (url === "/wrapper") return { html: `<iframe src="/choices"></iframe>${footerSettings}` };
      if (url === "/choices") return { html: cookieDialog };
    });
  assert.deepEqual(receipts.map(r => r.path), ["/", "/wrapper", "/choices", "/reject-cookies"]);
  assert.equal(arm.consent.banner.cmp, null);
  assert.equal(arm.consent.interaction.layer, 1);
  assert.equal(new URL(arm.consent.interaction.frameUrl!).pathname, "/choices");
});

for (const linked of [true, false]) {
  test(`inline OneTrust settings only authorize an associated panel, linked=${linked}`, async t => {
    const { receipts, arm } = await visit(t, { consentMode: "reject-all" }, () => `
      ${footerSettings}
      <section role="dialog"><p>We use cookies.</p>
        <button id="onetrust-accept-btn-handler">Accept all</button>
        <button class="cookie-setting-link" ${linked ? 'aria-controls="panel"' : ""}
          onclick="fetch('/preferences'); document.getElementById('panel').hidden = false">Cookie settings</button>
      </section>
      <section role="dialog" id="panel" hidden>
        <p>${linked ? "Preferences" : "Pending friend requests"}</p>
        <button class="ot-pc-refuse-all-handler" onclick="fetch('/refused')">Reject all</button>
      </section>`);
    assert.deepEqual(receipts.map(r => r.path), linked ? ["/", "/preferences", "/refused"] : ["/", "/preferences"]);
    assert.equal(arm.consent.banner.cmp, "OneTrust");
    assert.equal(arm.consent.banner.hasSettingsEntry, true);
    assert.equal(arm.consent.interaction.layer, linked ? 2 : null);
    assert.equal(arm.consent.interaction.clicked, linked);
  });
}

test("an unrelated dialog and hidden frame cannot authorize a consent choice", async t => {
  const { receipts, arm } = await visit(t, { consentMode: "reject-all" }, () => `
    ${invitations}
    <iframe src="/choices" style="opacity:0"></iframe>
    <footer><a class="cookie-setting-link" href="/settings">Cookie settings</a></footer>`,
    url => url === "/choices" ? { html: cookieDialog } : undefined);
  assert.deepEqual(receipts.map(r => r.path), ["/", "/choices"]);
  assert.equal(arm.consent.interaction.clicked, false);
  assert.equal(arm.consent.banner.detected, false);
  assert.equal(arm.consent.banner.hasFirstLayerReject, false);
  assert.equal(arm.consent.banner.cmp, null);
});

for (const panel of ["first layer", "inside banner", "linked panel", "unrelated only"] as const) {
  test(`generic consent ignores a separate invitation dialog with the same label: ${panel}`, async t => {
    const first = panel === "first layer";
    const linked = panel === "linked panel";
    const { receipts, arm } = await visit(t, { consentMode: "reject-all" }, () => `
      <section role="dialog" ${first ? "" : "hidden"}>
        <p>Pending friend requests</p><a href="/privacy">Privacy policy</a>
        <button onclick="fetch('/declined-invitations')">Reject all</button>
      </section>
      <section role="dialog"><p>We use cookies for analytics.</p>
        ${first ? "" : `<button ${linked ? 'aria-controls="details"' : ""}
          onclick="fetch('/settings'); document.querySelectorAll('[hidden]').forEach(el => el.hidden = false)">Cookie settings</button>`}
        ${first || panel === "inside banner" ? `<button ${first ? "" : "hidden"} onclick="fetch('/declined-cookies')">Reject all</button>` : ""}
      </section>
      ${linked ? '<section id="details" hidden><button onclick="fetch(\'/declined-cookies\')">Reject all</button></section>' : ""}`);
    const expected = panel === "unrelated only" ? ["/settings"] : first ? ["/declined-cookies"] : ["/settings", "/declined-cookies"];
    assert.deepEqual(receipts.map(r => r.path), ["/", ...expected]);
    assert.equal(arm.consent.interaction.clicked, panel !== "unrelated only");
    assert.equal(arm.consent.interaction.layer, panel === "unrelated only" ? null : first ? 1 : 2);
    assert.equal(arm.consent.banner.hasFirstLayerReject, first);
    assert.equal(arm.consent.verification.consistency === "verified", false);
  });
}

for (const mode of ["same canvas", "separate canvas", "blocked reader"] as const) {
  test(`GPC header, script delivery and actual canvas readback: ${mode}`, async t => {
    const separate = mode === "separate canvas";
    const blocked = mode === "blocked reader";
    const { receipts, arm } = await visit(t, { gpcEnabled: separate, shieldsMode: blocked ? "standard" : "off" },
      port => `<script src="http://reader.localhost:${port}/fixture-reader.js"></script>`,
      url => url === "/fixture-reader.js" ? { script: `
        const drawn = document.createElement("canvas");
        drawn.getContext("2d").fillText("Sample 0123456789", 4, 20);
        const signal = navigator.globalPrivacyControl === true;
        const read = signal ? document.createElement("canvas") : drawn;
        if (read.toDataURL().startsWith("data:image/png")) {
          fetch("/read-complete", { method: "POST", body: JSON.stringify({ signal, same: read === drawn }) });
        }` } : undefined);
    assert.deepEqual(receipts.map(r => r.path), blocked ? ["/"] : ["/", "/fixture-reader.js", "/read-complete"]);
    for (const r of receipts) assert.equal(r.gpc, separate ? "1" : undefined);
    if (!blocked) assert.deepEqual(JSON.parse(receipts[2].body), { signal: separate, same: !separate });
    assert.equal(arm.gpcPageReadback, separate);
    const script = arm.network.find(r => r.domain === "reader.localhost")!;
    assert.equal(script.shields.matched, true);
    assert.equal(script.shields.blocked, blocked);
    assert.equal(arm.summary.thirdPartyRequests, blocked ? 0 : 1);
    assert.equal(arm.probes.fingerprinting.status, "complete");
    const canvas = arm.fingerprinting.filter(f => f.kind === "canvas");
    assert.deepEqual(canvas.map(f => f.scriptDomains), mode === "same canvas" ? [["reader.localhost"]] : []);
  });
}

test("a local replacement can load without delivering the script request or counting a contact", async t => {
  const { receipts, arm } = await visit(t, { shieldsMode: "standard" },
    port => `<script src="http://reader.localhost:${port}/local-replacement.js" onload="fetch('/loaded')"></script>
      <script src="http://reader.localhost:${port}/unsupported-replacement.js" onerror="fetch('/aborted')"></script>
      <script src="http://reader.localhost:${port}/only-suggest.js"></script>`,
    url => url.endsWith(".js") ? { script: "fetch('/executed')" } : undefined);
  const paths = receipts.map(r => r.path);
  assert.ok(paths.includes("/loaded"));
  assert.ok(paths.includes("/aborted"));
  assert.ok(!paths.includes("/local-replacement.js"));
  assert.ok(!paths.includes("/unsupported-replacement.js"));
  assert.ok(paths.includes("/only-suggest.js"));
  assert.equal(paths.filter(p => p === "/executed").length, 1);
  const local = arm.network.find(row => row.url.endsWith("/local-replacement.js"))!;
  assert.equal(local.shields.redirect, "noop.js");
  assert.equal(local.shields.blocked, true);
  assert.equal(local.status, null);
  assert.equal(local.protocol, null);
  assert.equal(local.encodedBytes, 0);
  assert.deepEqual(local.responseHeaders, {});
  assert.equal(arm.summary.thirdPartyRequests, 1);
});

test("a rule match after a redirect only counts as blocked if the receiver saw no script request", async t => {
  const { receipts, arm } = await visit(t, { shieldsMode: "standard" },
    port => `<script src="http://reader.localhost:${port}/direct/fixture-reader.js"></script>
      <script src="/forward"></script>`,
    (url, port) => {
      if (url === "/forward") return { status: 302, location: `http://reader.localhost:${port}/via/fixture-reader.js` };
      if (url.endsWith("/fixture-reader.js")) return { script: "fetch('/executed')" };
    });
  const paths = receipts.map(r => r.path);
  assert.ok(paths.includes("/forward"));
  assert.ok(!paths.includes("/direct/fixture-reader.js"));
  const matched = arm.network.filter(row => row.shields.matched);
  assert.equal(matched.length, 2);
  const direct = matched.find(row => new URL(row.url).pathname === "/direct/fixture-reader.js")!;
  const redirected = matched.find(row => new URL(row.url).pathname === "/via/fixture-reader.js")!;
  assert.equal(direct.shields.blocked, true);
  assert.deepEqual(redirected.redirectChain.map(hop => new URL(hop).pathname), ["/forward"]);
  // Chromium can follow the redirect without a second interception. Check
  // actual delivery rather than requiring that limitation to persist.
  const delivered = paths.includes("/via/fixture-reader.js");
  assert.equal(paths.includes("/executed"), delivered);
  assert.equal(redirected.shields.blocked, !delivered);
  assert.equal(arm.summary.thirdPartyRequests, delivered ? 1 : 0);
});

for (const shieldsMode of ["off", "standard"] as const) {
  test(`isolated child recovers requests and discloses possible gaps (${shieldsMode})`, async t => {
    const { receipts, arm } = await visit(t, { shieldsMode },
      port => `<iframe src="http://frame.localhost:${port}/isolated"></iframe>`,
      (url, port) => url === "/isolated" ? {
        isolate: true,
        html: `<script src="http://reader.localhost:${port}/fixture-reader.js"></script>
          <script>fetch("/g/collect?v=2&en=page_view")</script>`
      } : undefined, "iframe-outside-page");
    const delivered = receipts.filter(r => r.path === "/fixture-reader.js").length;
    assert.equal(delivered, shieldsMode === "standard" ? 0 : 1);
    const [reader] = arm.network.filter(row => row.domain === "reader.localhost");
    assert.equal(reader.shields.blocked, !delivered);
    assert.equal(receipts.filter(r => r.path === "/g/collect").length, 1);
    assert.equal(arm.beacons[0]?.requests, 1);
  });
}

test("a popup leaves a visible gap in the measured visit", async t => {
  await visit(t, {}, () => '<script>open("/separate")</script>', undefined, "popup-outside-page");
});

test("a server response that Chromium refuses to follow still establishes contact", async t => {
  const { receipts, arm } = await visit(t, {},
    port => `<img src="http://redirect.localhost:${port}/g/collect?v=2&en=page_view">`,
    url => url === "/g/collect" ? { status: 302, location: "about:blank" } : undefined);
  assert.equal(receipts.filter(r => r.path === "/g/collect").length, 1);
  assert.equal(arm.network.filter(r => r.domain === "redirect.localhost").length, 1);
  assert.equal(arm.beacons[0]?.requests, 1);
});

test("a Blob send with a known length is checked transiently for the typing value", async t => {
  const { receipts, arm, report } = await visit(t, { activeInputProbe: true }, port => `
    <input type="text" name="contact"><script>
    document.querySelector("input").oninput = ({target}) => {
      navigator.sendBeacon("http://blob.localhost:${port}/event", new Blob([target.value], { type: "text/plain" }));
    };</script>`);
  const sent = receipts.filter(r => r.path === "/event");
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /^sblcanary[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(report).includes(sent[0].body));
  assert.deepEqual(arm.keystrokes.leaks.map(l => [l.domain, l.transport]), [["blob.localhost", "beacon"]]);
});

test("a page that stalls after a confirmed send keeps partial coverage and the positive evidence", async t => {
  const { receipts, arm, report } = await visit(t, { activeInputProbe: true }, port => `
    <input type="text" name="contact"><script>
    document.querySelector("input").oninput = ({target}) => {
      navigator.sendBeacon("http://sent.localhost:${port}/send", target.value);
      const until = performance.now() + 5200;
      while (performance.now() < until) { /* outlast the five-second readback */ }
    };</script>`);
  const sent = receipts.find(r => r.path === "/send")!;
  assert.match(sent.body, /^sblcanary[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(report).includes(sent.body));
  assert.equal(arm.probes.keystrokes.status, "partial");
  assert.equal(arm.keystrokes.fieldsTyped, 0);
  assert.deepEqual(arm.keystrokes.leaks.map(l => [l.domain, l.transport]), [["sent.localhost", "beacon"]]);
});

test("filter failures abort that request while a query rewrite still reaches the receiver", async t => {
  let failed = false;
  const { receipts } = await visit(t, { shieldsMode: "standard" },
    () => '<script>fetch("/strip?marker=synthetic"); fetch("/abort").catch(() => {})</script>',
    undefined, "route-outcome-unresolved", {
      check: () => false,
      checkDetailed: url => {
        if (url.endsWith("/abort") && !failed) throw new Error("fixture filter failure");
        return JSON.stringify({ rewrittenUrl: url.includes("/strip?") ? url.split("?")[0] : null });
      },
      checkWithMethod: () => { failed = true; throw new Error("fixture fallback failure"); }
    });
  assert.ok(failed);
  assert.equal(receipts.filter(r => r.path === "/abort").length, 0);
  assert.deepEqual(receipts.filter(r => r.path === "/strip").map(r => !!r.hasQuery), [false]);
});

test("the filter rejects an oversized URL and keeps the omission visible", async t => {
  const { receipts } = await visit(t, { shieldsMode: "standard" },
    () => '<script>fetch("/large?" + "x".repeat(270000)).catch(() => {})</script>', undefined, "request-cap-reached");
  assert.equal(receipts.some(r => r.path === "/large"), false);
});

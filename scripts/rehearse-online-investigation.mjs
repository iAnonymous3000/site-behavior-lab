// A receiver independent of both the page observer and evidence reader.
// All DNS and TLS dials terminate at this process's loopback fixture. This
// harness cannot be reached by a site, intent, imported file or HTTP handler.
import { strict as assert } from "node:assert";
import { createHash, X509Certificate } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:https";
import { connect } from "node:net";
import { once } from "node:events";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const load = path => require(resolve(".unit-test-dist/lib", path + ".js"));
const { conduct } = load("v3/online/run");
const { analyze } = load("v3/online/analysis");
const { openBundle } = load("v3/online/evidence");
const { investigationStream } = load("v3/online/stream");
const { readStream } = load("v3/online/client");
const { ONLINE_VERSION } = load("v3/online/protocol");
const { startPublicScanProxy } = load("public-scan-proxy");
const { buildArmContextOptionsV3 } = load("v3/scanner/run-arm");
const { partitionedStorageProfileV3 } = load("v3/scanner/chromium-profile");
const { sendsDnt, sendsGpc } = load("v3/journey/plan");
const { browserProcessEnvironment } = load("browser-process-env");
// Refuse a reused path before launching a browser. Keep exclusive writes at
// publication too, in case another process opened the path in the meantime.
const output = process.argv[2];
const withCounts = output && process.env.SBL_RECEIVER_COUNTS === "1";
for (const file of output ? [output, ...(withCounts ? [output + ".receiver.json"] : [])] : []) {
  try {
    await lstat(file);
    throw new Error("Choose a new rehearsal output path.");
  } catch (issue) {
    if (issue.code !== "ENOENT") throw issue;
  }
}
const series = process.argv[3] === "--generated" ? "development" : process.argv[3] === "--reserved" ? "reserved" : null;
const reference = process.argv[4] === "--reference";
assert.ok(process.argv.length <= 5 && (!process.argv[4] || series && reference), "Unknown comparison");
const controls = series ? await import("./control-receiver.mjs") : null;
if (series) assert.ok(output && !withCounts, "Use an exclusive output path for a generated series.");
const exercise = series ? controls.controlled(series, output) : null;
const directory = await mkdtemp(join(tmpdir(), "sbl-investigation-"));
const denied = process.argv[3] === "--denied";
const directoryCase = process.argv[3] === "--directory";
const quiet = process.argv[3] === "--quiet" || directoryCase;
const unconfirmed = process.argv[3] === "--unconfirmed";
const variable = process.argv[3] === "--variable";
const contexts = process.argv[3] === "--contexts";
const parameters = process.argv[3] === "--parameters";
const parameterControls = {
  address: "/outside", identifier: "/local-metric", unconfirmed: "/not-ok", opaque: "/body",
  title: "/stat;a=1;title=fixture-secret"
};
function inputCounts(requests) {
  const inputs = Object.entries(parameterControls);
  const sent = status => requests.filter(r => r.finished === status && inputs.some(([, path]) => path === r.path)).length;
  return {
    ...Object.fromEntries(inputs.map(([key, path]) => [key, requests.filter(r => r.path === path).length])),
    sent204: sent(204), sent503: sent(503)
  };
}
const partialFields = process.argv[3] === "--partial-fields";
const bannerSource = process.argv[3] === "--cookieyes" ? "cookieyes" :
  process.argv[3] === "--complianz" ? "complianz" : "explicit";
const embedded = process.argv[3] === "--frame-banner" ? "frame" : process.argv[3] === "--shadow-banner" ? "shadow" : null;
const banner = embedded || unconfirmed || process.argv[3] === "--banner" || bannerSource !== "explicit";
const savedChoice = bannerSource === "cookieyes" ? "cookieyes-consent=consentid:fixture-secret,consent:no,action:yes,necessary:yes,analytics:no,performance:no,advertisement:no" :
  bannerSource === "complianz" ? "cmplz_statistics=deny" : "analytics_consent=denied";
const continued = process.argv[3] === "--continued";
const eventsOnly = process.argv[3] === "--events-only";
const fictional = process.argv[3] === "--fictional";
const passages = fictional || process.argv[3] === "--passages";
const notice = passages || process.argv[3] === "--notice" || continued || eventsOnly;
assert.ok(!process.argv[3] || series || quiet || denied || variable || contexts || parameters || partialFields || banner || notice || process.argv[3] === "--repeat", "Unknown fixture");
const repeat = process.argv[3] === "--repeat";
const paths = ["/", "/legal/privacy-policy", "/legal/cookie-settings", "/pricing", "/privacy/websites", "/privacy/data-preferences"];
const log = [];
let phase;
const observe = !!series || notice || contexts || parameters || partialFields || variable || denied || quiet;
const intent = {
  origin: "https://example.org", version: ONLINE_VERSION, requestId: "1".repeat(32),
  authorized: true, choices: !observe, markers: !observe, repeat
};
const before = "238572.1436613790", after = "124163.1197218190";

function html(path) {
  if (parameters) return `<!doctype html><title>Questions</title><body style="height:2500px">
    <h1>Community information</h1>
    <p>Visit this page for local information and questions about our services.</p>
    <script>
      fetch("https://example.net/outside?some_key=" + encodeURIComponent(location.href), {mode:"no-cors"});
      fetch("/local-metric", {method:"POST",body:JSON.stringify({event:"page_view",accountId:"fixture-secret"})});
      fetch("/not-ok?ev=PAGE_VIEW");
      fetch("/body", {method:"POST",body:"fixture-secret"});
      fetch("/stat;a=1;title=fixture-secret");
    </script></body>`;
  if (partialFields) return `<!doctype html><title>Test site</title><body style="height:2500px">
    ${path === "/" ? '<h1>Test site</h1><a href="/legal/privacy-policy">Privacy &amp; Cookie Policy</a>' :
      '<h1>Privacy &amp; Cookie Policy</h1><p>We use analytics to measure visits.</p>'}
    <script>
    fetch("/g/collect?v=2&tid=G-TEST&en=page_view");
    fetch("https://www.clarity.ms/collect",{method:"POST",mode:"no-cors",body:"fixture-secret"});
    fetch("/cdn-cgi/zaraz/t",{method:"POST",body:JSON.stringify({client:{email:"fixture-secret@example.org"}})});
    </script></body>`;
  if (directoryCase && path === "/") {
    return '<!doctype html><title>Public information</title><h1>Public information</h1>' +
      '<p>Read the notices for our services.</p><a href="/privacy">Privacy</a>';
  }
  if (directoryCase && path === "/privacy") {
    return '<!doctype html><title>Privacy Center</title><h1>Privacy Center</h1><p>Choose a service to read its notice.</p>' +
      '<a href="/legal/privacy-policy"><h2>Privacy policy</h2></a>';
  }
  if (quiet) return `<!doctype html><title>Public information</title><body style="height:2500px">
    <h1>${path === "/" ? "Public information" : "Website privacy policy"}</h1>
    <p>Test an empty measurement inventory with a qualified statement.</p>
    ${path === "/" ? '<a href="/legal/privacy-policy">Privacy policy</a>' :
      '<p>We do not use Google Analytics.</p><p>Exceptions apply for registered accounts. Internal code fixture-secret.</p>'}
    </body>`;
  if (variable) {
    const active = phase.variant === "gpc" && phase.round === 1;
    const page = path === "/" ? `<h1>Exercise site</h1>
      <p>A public page with many navigation links and a privacy statement in the footer.</p>
      ${'<a href="/directory">Information</a>'.repeat(1200)}
      <footer><a href="/privacy-and-security">Policies and notices</a></footer>
      ${active ? '<img src="https://www.facebook.com/tr/?id=321&ev=PageView">' : ""}` :
      '<h1>Website privacy policy</h1><p>We do not use Google Analytics.</p><p>Further information about how our public website measures visits and uses cookies is available in this privacy policy.</p>';
    return `<!doctype html><title>Public information</title><body style="min-height:2300px">${page}</body>`;
  }
  if (contexts) return `<!doctype html><html lang="en"><title>Public information</title>
    <meta http-equiv="Content-Security-Policy" content="img-src 'none'">
    <body style="height:2500px"><h1>Requests from different contexts</h1>
    <p>Controlled fixture for requests from a top-level page, cross-site frame and service worker.</p>
    <img alt="" src="/g/collect?v=2&tid=G-TEST&cid=1.2&en=csp">
    <iframe title="Context fixture" src="https://example.net/child"></iframe>
    <script src="/measurement.js"></script>
    <script>
      history.replaceState(null, "", "#section");
      addEventListener("scroll", () => {
        if (scrollY + innerHeight >= document.documentElement.scrollHeight - 3) document.body.style.height = "5000px";
      });
      navigator.serviceWorker.register("/sw.js"); window.helper=new Worker("/worker.js")
    </script>
    </body></html>`;
  if (passages) {
    const content = path === paths[1] ? `<h1>Website privacy policy</h1>
      <p>If “Do Not Track” is set before a device visits Example.org, third-party conversion tracking and retargeting tools won’t load on the site.</p>
      <p>We never send page titles to Google Analytics.</p>
      <p>The _ga cookie expires within 12 days.</p>
      <p>We never use Google Analytics to identify you.</p>` :
      `<h1>Example service</h1><a href="/legal/privacy-policy">Privacy policy</a>
      <script>document.cookie="_ga=GA1.2.238572.1436613790; Secure; Max-Age=1728000; Path=/";</script>
      <script src="https://www.googletagmanager.com/gtag/js?id=AW-1903376424"></script>
      <img alt="" src="https://www.google-analytics.com/g/collect?v=2&amp;tid=G-TEST&amp;cid=1.2&amp;en=page_view&amp;dt=fixture-secret">`;
    return '<!doctype html><html lang="en"><title>Example service</title><body style="height:2500px">' + content +
      '<p>This is a controlled public information page for ' + (fictional ? "a fictional" : "this") + ' service. All requests stay in the local test.</p></body></html>';
  }
  if (notice) {
    const content = path === paths[1] ? `<h1>Privacy policy</h1>
      <p>Last updated December 19, 2026</p>
      <p>Some tools help us understand “retargeting.” If “Do Not Track” is set before a device visits Example.org, third-party conversion tracking and retargeting tools won’t load on the website.</p>
      <a href="/vendors">Third-party services</a><a href="/cookies">Cookie policy</a>
      <a href="https://example.net/vendors">Vendor list</a>` :
      path === "/vendors" ? `<h1>Third-party tools and sites</h1><p>Google Analytics</p>
        <button onclick="fetch('/forbidden')">Reject all</button>` :
      path === "/cookies" ? "<h1>Cookie policy</h1><p>We retain analytics data for 30 days.</p>" :
      `<h1>Example services</h1><a href="/legal/privacy-policy">Privacy policy</a>
        <script src="https://example.net/measure.js"></script>
        <script>
          if (${!eventsOnly} && (${continued} || navigator.doNotTrack !== "1")) {
            const script = document.createElement("script");
            script.src = "https://www.googletagmanager.com/gtag/js?id=AW-1903376424";
            document.head.append(script);
          }
          const pixel = new Image();
          pixel.src = "https://example.net/static.gif?diagnosis=fixture-secret&dl=" + encodeURIComponent(location.href);
          document.body.append(pixel);
        </script><img src="/static.gif">
        ${eventsOnly ? '<img src="https://googleads.g.doubleclick.net/pagead/viewthroughconversion/555444333/">' : ""}`;
    return '<!doctype html><html lang="en"><title>Example</title><body style="height:2500px">' + content +
      '<p>Public information page for a controlled service. We explain our practices and describe the choices available to visitors.</p></body></html>';
  }
  if (embedded) {
    const dialog = '<section role="dialog"><p>Optional analytics cookies</p>' +
      '<button type="button" id="decline">Reject all</button><button type="button" id="accept">Accept all</button></section>';
    const choose = `root.querySelector("#accept").onclick=()=>fetch("/forbidden");
      root.querySelector("#decline").onclick=()=>{
        document.cookie="${savedChoice}; Secure; path=/";
        root.querySelector("section").remove();
      };`;
    if (path === "/consent") return '<!doctype html><title>Options</title><body>' + dialog +
      '<script>const root=document;' + choose + '</script></body>';
    return `<!doctype html><title>Public information</title><body style="min-height:2500px">
      <h1>Welcome to the test service</h1><p>Read our public information and manage your optional settings.</p>
      <div id="surface"></div><script>
      if (!document.cookie.includes("${savedChoice}")) {
        const host = document.querySelector("#surface");
        ${embedded === "frame" ? 'host.innerHTML=\'<iframe title="Cookie choices" src="/consent"></iframe>\';'
          : 'const root=host.attachShadow({ mode:"open" });root.innerHTML=' + JSON.stringify(dialog) + ';' + choose}
        if (!navigator.globalPrivacyControl) {
          const pixel=document.createElement("img");
          pixel.src="https://www.facebook.com/tr/?id=123&ev=PageView&ud[em]=fixture-secret&location="+encodeURIComponent(location.href);
          document.body.append(pixel);
        }
      }
      </script></body>`;
  }
  if (banner) return `<!doctype html><html lang="fr"><title>Portail</title>
    <body style="min-height:2500px"><h1>Portail de démonstration</h1>
    <section role="dialog"><p>Cookies facultatifs</p><button id="decline">${bannerSource === "explicit" ? "Tout refuser" : "Reject all optional cookies"}</button>
    <button id="accept">Tout accepter</button></section><script>
    const hide=()=>document.querySelector("section").remove();
    document.querySelector("#accept").onclick=()=>fetch("/forbidden");
    document.querySelector("#decline").onclick=()=>{
      ${unconfirmed ? "" : 'document.cookie="' + savedChoice + '; Secure; path=/";'}
      ${bannerSource === "complianz" ? 'document.cookie="cmplz_banner-status=dismissed; Secure; path=/";' : ""}
      hide();
    };
    if(document.cookie.includes("${savedChoice}"))hide();
    else if(!navigator.globalPrivacyControl){
      const pixel=document.createElement("img");
      pixel.src="https://www.facebook.com/tr/?id=123&ev=PageView&ud[em]=fixture-secret&location="+encodeURIComponent(location.href);
      document.body.append(pixel);
    }
    </script></body></html>`;
  return `<!doctype html><html lang="en" data-country-code="US" data-needs-consent="False">
    <title>Independent cookie fixture</title><body style="height:3100px"><h1>${path === paths[1] ? "Privacy policy" : path === paths[4] ? "Website privacy notice" : "Field notes"}</h1>
    <a href="/legal/privacy-policy">Privacy policy</a>
    <a href="/pricing">Plans</a>
    <a href="https://example.net/checkout?device_id=fixture-secret">Checkout</a>
    <a href="/delete">Cookie settings</a><a href="/profile?account=secret">Privacy preferences</a>
    ${path === paths[1] ? '<a href="/privacy/websites">Website privacy policy</a><p>We honor Global Privacy Control.</p>' : ""}
    ${path === paths[4] ? `<a href="/legal/cookie-settings">Cookie settings</a><a href="/privacy/data-preferences">Data preferences</a>
      <button aria-expanded="false" aria-controls="terms" onclick="fetch('/forbidden')">How we measure visits</button>
      <section id="terms" hidden><p>If you send a Do Not Track signal, Example will not use the tools
      described in the <a href="#metrics">Metrics</a> section.</p><p>fixture-secret</p></section>` : ""}
    ${path === paths[5] ? `<section><p>You can opt out of first-party analytics.</p>
      <button type="button">Opt-out of first-party data collection</button>
      <script>
      const off = document.querySelector("button");
      if (document.cookie.includes("demo-1st-party-data-opt-out=true")) off.hidden=true;
      off.onclick=()=>{document.cookie="demo-1st-party-data-opt-out=true; max-age=31536000; path=/; Secure"; off.hidden=true};
      </script></section>` : ""}
    ${path === paths[2] ? `<details><summary>About analytics</summary><p>We only use analytics cookies with your consent.</p>
      <p>fixture-secret</p></details>
      <form><fieldset><legend>Analytics</legend>
        <input type=radio name=stat id=positive value=yes checked><label for=positive>Yes</label>
        <label for=analytics-deny><input type=radio name=stat id=analytics-deny value=no>I do not agree</label>
      </fieldset><fieldset><legend>Preferences</legend>
        <input type=radio name=extra id=allow-more value=yes checked><label for=allow-more>Yes</label>
        <label for=decline-preference><input type=radio name=extra id=decline-preference value=no>Off</label>
      </fieldset><button type=submit>Save choices</button></form><p class="settings-success" hidden>Your cookie settings have been updated.</p>` : ""}
    <script src="https://example.net/measure.js?opaque=fixture-secret"></script>
    <script>
    const signals = navigator.globalPrivacyControl || navigator.doNotTrack === "1";
    const state = JSON.parse(decodeURIComponent(document.cookie.split("; ").find(c=>c.startsWith("siteConsent="))?.slice(12) || "null"));
    const consent = !signals && (!state || state.analytics);
    const collect = (event,id="${before}",more="")=>sendEvent("/g/collect?v=2&tid=G-TEST&cid="+id+"&en="+event+
      "&dl="+encodeURIComponent(location.href)+"&gcs="+(id==="${before}"?"G101":"G100")+"&npa=1"+more);
    if(consent) {
      document.cookie="_ga=GA1.2.${before}; Secure; path=/; max-age=100000";
      collect("page_view");
    }
    localStorage.setItem("private","fixture-secret");
    const permissions = value => ({ad_storage:value, ad_user_data:value, ad_personalization:value});
    window.dataLayer=[["consent","default",{analytics_storage:consent?"granted":"denied",...permissions(state?.analytics?"granted":"denied")}]];
    if (state?.analytics) localStorage.setItem("_gcl_ls","fixture-secret");
    document.body.append(Object.assign(document.createElement("img"),{src:"https://example.net/static.gif"}));
    const form = document.forms[0];
    if(form) {
      const no = document.getElementById("analytics-deny"), other = document.getElementById("decline-preference");
      if(state) { no.checked=!state.analytics; other.checked=!state.preference; }
      form.addEventListener("change",e=>{if(consent)collect("form_start","${before}","&ep.first_field_id="+e.target.id)},{once:true});
      form.addEventListener("submit",e=>{
        e.preventDefault();
        document.cookie="siteConsent="+encodeURIComponent(JSON.stringify({analytics:!no.checked,preference:!other.checked}))+"; path=/; Secure; max-age=15724800";
        if (!no.checked) {
          dataLayer.push(["consent","update",permissions("granted")]);
          sendEvent("/g/collect?v=2&tid=G-TEST&cid=${before}&en=update&gcs=G111&npa=0");
        }
        document.querySelector(".settings-success").hidden=false;
        if(no.checked){
          dataLayer.push(["consent","update",{analytics_storage:"denied"}]);
          window.addEventListener("scroll",()=>collect("scroll","${after}","&epn.percent_scrolled=75"),{once:true});
        }
      });
    }
    </script></body></html>`;
}

let server, browser, proxy;
try {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=example.org",
    "-keyout", join(directory, "key.pem"), "-out", join(directory, "cert.pem")], { stdio: "ignore", timeout: 15000 });
  server = createServer({ key: await readFile(join(directory, "key.pem")), cert: await readFile(join(directory, "cert.pem")) },
    (req, res) => {
      const url = new URL(req.url, "https://" + req.headers.host);
      if (exercise) return exercise.serve(req, res, url);
      const entry = {
        phase, host: url.hostname, path: url.pathname, at: performance.now(), cookie: req.headers.cookie ?? "",
        titleSeen: passages && url.searchParams.get("dt") === "fixture-secret",
        event: url.searchParams.get("en"), gpc: req.headers["sec-gpc"], dnt: req.headers.dnt
      };
      log.push(entry);
      if (parameters) res.once("finish", () => { entry.finished = res.statusCode; });
      if (denied) return res.writeHead(429, { "content-type": "text/html" }).end("<title>Too many requests</title>");
      if (embedded === "frame" && url.pathname === "/consent") {
        res.writeHead(200, { "Content-Type": "text/html;charset=UTF-8" }).end(html(url.pathname));
        return;
      }
      if (parameters && url.pathname !== "/") return res.writeHead(url.pathname === "/not-ok" ? 503 : 204).end();
      if (partialFields && ["/collect", "/cdn-cgi/zaraz/t"].includes(url.pathname)) return res.writeHead(204).end();
      if (contexts && url.pathname !== "/") {
        const code = source => res.writeHead(200, { "content-type": "text/javascript" }).end(source);
        if (url.pathname === "/measurement.js") return code(`fetch("/api/event", {method:"POST",
          body:JSON.stringify({name:"pageview",domain:"example.org",url:location.href})})`);
      if (url.pathname === "/worker.js") return code(phase.variant === "dnt"
        ? 'fetch("/g/collect?v=2&tid=G-TEST&cid=1.2&en=page_view")' : "self.onmessage = () => {}");
      if (url.pathname === "/g/collect") return res.writeHead(204).end();
        if (url.pathname === "/sw.js") return code(`self.addEventListener("activate",ev=>ev.waitUntil(
          fetch("/api/send",{method:"POST",body:JSON.stringify({type:"event",
            payload:{hostname:"example.org",website:"fixture-secret",url:"/",name:"fixture-secret"}})})))`);
        if (url.pathname === "/child") return res.writeHead(200, { "content-type": "text/html" }).end(
          '<!doctype html><p>Frame</p><script>fetch("/matomo.php?idsite=25&rec=1&url=fixture-secret")</script>');
        if (["/api/send", "/api/event", "/matomo.php", "/favicon.ico"].includes(url.pathname)) return res.writeHead(204).end();
        return res.writeHead(404).end();
      }
      if (eventsOnly && url.pathname === "/pagead/viewthroughconversion/555444333/") {
        res.writeHead(204).end();
        return;
      }
      if (notice && url.pathname === "/gtag/js") { res.writeHead(200, { "Content-Type": "text/javascript" }).end("void 0"); return; }
      if (notice && url.pathname === "/static.gif" && url.hostname === "example.org") {
        res.writeHead(204, { "Set-Cookie": "_ga=fixture-secret; Domain=example.net; Secure" }).end();
        return;
      }
      if (url.pathname === "/g/collect" || url.pathname === "/static.gif" || url.pathname === "/tr/") { res.writeHead(204).end(); return; }
      if (url.pathname === "/measure.js") {
        res.writeHead(200, { "Content-Type": "text/javascript" }).end(notice ?
          'document.cookie="_ga=GA1.2.238572.1436613790; Path=/; Secure";' : "window.sendEvent = url => fetch(url);");
        return;
      }
      if (url.pathname === paths[5]) { res.writeHead(302, { location: "/en-US" + paths[5] }).end(); return; }
      if (url.pathname === "/en-US" + paths[5]) url.pathname = paths[5];
      if (!paths.includes(url.pathname) && !(directoryCase && url.pathname === "/privacy") && !(variable && url.pathname === "/privacy-and-security") && !(notice && ["/vendors", "/cookies"].includes(url.pathname))) { res.writeHead(404).end(); return; }
      res.writeHead(200, { "Content-Type": "text/html;charset=UTF-8", "Cache-Control": "no-store" }).end(html(url.pathname));
    });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  proxy = await startPublicScanProxy({
    // These hostnames are protocol labels only. The injected dial always
    // connects to the fixture's 127.0.0.1 TLS socket, including third parties.
    resolveHost: async hostname => ["example.org", "example.net", "www.clarity.ms", "www.facebook.com", "www.googletagmanager.com", "www.google-analytics.com", "googleads.g.doubleclick.net"].includes(hostname) ? [{ address: "93.184.216.34", family: 4 }] : [],
    connectUpstreamForTests: () => connect(server.address().port, "127.0.0.1")
  });
  // Chromium checks the worker script outside Playwright's per-context
  // certificate handling. Trust just this throwaway loopback fixture key
  // in the test process. Never install it in an OS or browser trust store.
  const cert = new X509Certificate(await readFile(join(directory, "cert.pem")));
  const spki = cert.publicKey.export({ type: "spki", format: "der" });
  const pin = createHash("sha256").update(spki).digest("base64");
  const storage = partitionedStorageProfileV3();
  browser = await chromium.launch({ headless: true, env: browserProcessEnvironment(),
    ignoreDefaultArgs: storage.ignoreDefaultArgs,
    args: [...storage.args, "--disable-background-networking", "--disable-sync", "--metrics-recording-only",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--ignore-certificate-errors-spki-list=" + pin] });
  const driver = {
    chromium: browser.version(), limits: () => () => null,
    fresh: mode => browser.newContext({
      ...buildArmContextOptionsV3({ device: "desktop", gpcEnabled: sendsGpc(mode), proxyServer: proxy.server }),
      ...(sendsDnt(mode) ? { extraHTTPHeaders: { DNT: "1" } } : {}), acceptDownloads: false
    })
  };
  if (reference) await controls.browserSample(driver, exercise, output);
  else await rehearse(driver);
} finally {
  await browser?.close();
  await proxy?.close();
  server?.closeAllConnections();
  server?.close();
  await rm(directory, { recursive: true, force: true });
}

async function rehearse(driver) {
  if (exercise) {
    const fresh = driver.fresh;
    driver.fresh = async mode => exercise.witness(await fresh(mode), () => controls.progressKey(phase));
  }
  let released = false;
  const response = investigationStream(intent, AbortSignal.timeout(12 * 60_000), (input, signal, update, capture) =>
    conduct(input, driver, signal, p => {
      phase = p;
      update(p);
    }, capture), () => { released = true; });
  const reader = readStream(intent, p => console.log(p.number, p.variant, p.round, p.document, p.role));
  const received = [];
  for await (const chunk of response.body) {
    reader.onChunk(chunk);
    received.push(chunk);
  }
  const result = reader.finish(Buffer.concat(received));
  assert.ok(released);
  const raw = JSON.stringify(result);
  const { evidence } = openBundle(raw, intent);
  assert.equal(evidence.stop, denied ? "challenge" : "complete");
  assert.ok(!raw.includes("fixture-secret") && !raw.includes(before) && !raw.includes(after) && !raw.includes("sblq"));
  if (exercise) {
    assert.ok(!raw.includes("fixture-"));
    await writeFile(output, raw, { mode: 0o600, flag: "wx" });
    exercise.finish(controls.recorded(analyze(result)), raw, browser.version());
  } else if (denied) {
    assert.equal(evidence.profiles.length, 0);
    assert.equal(log.filter(e => e.path === "/").length, 1);
    assert.equal(evidence.discovery[0].visit.observed.status, 429);
    assert.equal(analyze(result).observed, 1);
  } else if (parameters) {
    const report = analyze(result);
    assert.equal(report.all.length, 9);
    for (const [i, sample] of report.all.entries()) {
      const rows = sample.visit.detail.review.parameters;
      assert.equal(rows.omitted, 0);
      const received = log.filter(r => r.phase.number === i + 1);
      for (const path of Object.values(parameterControls)) {
        assert.deepEqual(received.filter(r => r.path === path).map(r => r.finished),
          [path === "/not-ok" ? 503 : 204]);
      }
      assert.equal(rows.rows.length, 5);
      const row = name => rows.rows.find(r => r.hints.includes(name));
      const outside = row("web-address");
      assert.equal(outside.site, "example.net");
      assert.equal(outside.status, 204);
      assert.equal(outside.hints.includes("page-match"), i !== 0);
      assert.deepEqual(row("identifier-key").hints, ["page-view", "event-key", "identifier-key"]);
      assert.deepEqual(row("title-key").sources, ["path"]);
      assert.equal(rows.rows.filter(r => r.partial && r.sources.includes("body")).length, 1);
      assert.equal(rows.rows.filter(r => r.status === null && r.hints.includes("page-view")).length, 1);
      assert.equal(rows.rows.filter(r => r.status === 204).length, 4);
    }
    console.log("45 controlled inputs, 36 with 2xx responses, 9 without a confirmed 2xx. No input values retained.");
  } else if (partialFields) {
    const report = analyze(result);
    assert.ok(report.source.noticeFound);
    assert.equal(report.all.length, 10);
    assert.equal(report.all.filter(s => s.diagnostic).length, 0);
    for (const [i, sample] of report.all.entries()) {
      const received = log.filter(r => r.phase.number === i + 1);
      assert.ok(sample.usable, sample.id + " " + sample.reasons.join(","));
      for (const [path, name] of [["/g/collect", "ga4"], ["/collect", "clarity-collect"], ["/cdn-cgi/zaraz/t", "cloudflare-zaraz"]]) {
        assert.equal(received.filter(r => r.path === path).length, 1);
        const beacon = sample.visit.beacons.find(b => b.format === name);
        const request = sample.visit.observed.requests.find(r => r.position === beacon?.position);
        assert.equal(request?.status, 204, name);
        assert.equal(request.delivery, "response");
        assert.equal(beacon.complete, name === "ga4");
        assert.equal(request.complete, name === "ga4");
        if (name === "cloudflare-zaraz") assert.deepEqual(beacon.categories, ["email"]);
      }
    }
    const views = report.matrix.find(m => m.mode === "default").metrics.pageView;
    assert.deepEqual([views.yes, views.tested, views.planned], [2, 2, 2]);
  } else if (quiet) {
    const report = analyze(result);
    assert.ok(report.source.noticeFound);
    assert.equal(report.source.statements.length, 0);
    assert.ok(report.source.withheld.some(h => h.reason === "exception" && h.statement.kind === "no-google-analytics"));
    assert.ok(report.all.every(s => s.usable && !s.visit.recipients.some(r => r.site !== "example.org")));
    assert.ok(report.matrix.find(m => m.mode === "default").metrics.collection.tested === 2);
    assert.equal(report.matrix.find(m => m.mode === "default").metrics.collection.yes, 0);
    if (directoryCase) {
      assert.deepEqual(evidence.discovery.map(d => [d.path, d.visit.document, d.visit.notice?.identified ?? false]), [
        ["/", "entry", false], ["/privacy", "notice", false], [paths[1], "web-notice", true]
      ]);
      assert.equal(log.filter(e => e.path === paths[1]).length, 1);
    }
    assert.ok(log.every(e => ["/", "/favicon.ico", paths[1], ...(directoryCase ? ["/privacy"] : [])].includes(e.path)));
  } else if (unconfirmed) {
    const report = analyze(result);
    const choices = report.all.filter(s => s.mode === "analytics-off" && s.step.role === "settings");
    assert.equal(choices.length, 2);
    assert.ok(choices.every(s => s.visit.observed.choice !== null && s.visit.observed.confirmed === null && !s.usable));
    assert.equal(report.matrix.find(m => m.mode === "analytics-off").metrics.collection.tested, 0);
    assert.ok(log.every(e => !e.cookie && e.path !== "/forbidden"));
  } else if (variable) {
    const report = analyze(result);
    const homes = log.filter(e => e.path === "/" && e.phase.variant === "gpc");
    assert.equal(homes.length, 3);
    assert.ok(homes.every(e => e.gpc === "1"));
    assert.equal(log.filter(e => e.path === "/tr/").length, 1);
    assert.equal(log.filter(e => e.path === "/directory").length, 0);
    assert.equal(report.study.truncated, true);
    assert.equal(report.source.statements[0].kind, "no-google-analytics");
    assert.equal(report.source.statements[0].identified, true);
    const gpc = report.matrix.find(m => m.mode === "gpc").metrics.collection;
    assert.equal(gpc.yes, 1);
    assert.equal(gpc.tested, 2);
    assert.ok(report.notes.find(n => n.key === "diagnostic")?.answer.includes("inconsistent"));
    assert.equal(report.all.filter(s => s.diagnostic && s.usable).length, 2);
  } else if (contexts) {
    const report = analyze(result);
    assert.deepEqual(report.all.map(s => s.mode).sort(),
      ["default", "default", "default", "dnt", "dnt", "dnt-header", "gpc", "gpc", "gpc-header"]);
    assert.ok(!raw.includes("measurement.js") && !raw.includes("idsite="));
    for (const [i, sample] of report.all.entries()) {
      const rows = log.filter(r => r.phase.number === i + 1);
      assert.ok(sample.usable, sample.id + " " + sample.reasons.join(","));
      assert.equal(sample.visit.detail.scrollMoved, true);
      assert.equal(sample.visit.observed.bottom, true);
      assert.equal(rows.filter(r => r.event === "csp").length, 0);
      assert.equal(sample.visit.observed.requests.filter(r => r.delivery === "blocked-csp").length, 1);
      assert.equal(rows.filter(r => r.event === "page_view").length, Number(sample.mode === "dnt"));
      assert.equal(sample.visit.incompleteNetwork, false, sample.id);
      const dedicated = sample.visit.observed.requests.filter(r => r.owner === "unattributed");
      assert.equal(dedicated.length, Number(sample.mode === "dnt"), sample.id);
      for (const request of dedicated) {
        assert.deepEqual(request.events, ["page_view"]);
        assert.equal(request.delivery, "response");
        assert.equal(request.status, 204);
        assert.equal(request.wire?.dnt, true);
        assert.equal(request.wire?.gpc, false);
      }
      const review = sample.visit.detail.review;
      const gpc = sample.mode === "gpc" || sample.mode === "gpc-header";
      const dnt = sample.mode === "dnt" || sample.mode === "dnt-header";
      for (const [path, route, owner] of [["/api/event", "plausible-event", "page"], ["/matomo.php", "matomo-record", "frame"],
        ["/api/send", "umami-event", "service-worker"]]) {
        const hits = rows.filter(r => r.path === path);
        assert.equal(hits.length, 1, path);
        const match = review.flows.filter(f => f.route === route && (f.via?.owner ?? "page") === owner);
        assert.equal(match.length, 1, sample.id + " " + route + " " + owner);
        assert.equal(match[0].site, hits[0].host);
        assert.equal(match[0].status, 204);
        assert.equal(match[0].method, path === "/matomo.php" ? "GET" : "POST");
        // Check actual delivery for each owner, even when the portable study
        // did not retain headers for a particular request.
        assert.equal(hits[0].gpc, gpc ? "1" : undefined, sample.id + " Sec-GPC " + owner);
        assert.equal(hits[0].dnt, dnt ? "1" : undefined, sample.id + " DNT " + owner);
      }
      // Chromium 161 exposes native false. Only full GPC changes the
      // page and frame. The experiment deliberately leaves workers native.
      assert.equal(sample.visit.observed.gpc, sample.mode === "gpc");
      assert.equal(sample.visit.observed.dnt, sample.mode === "dnt");
      assert.equal(review.contexts.limited, false);
      assert.deepEqual([...review.contexts.rows].sort((a, b) => a.kind.localeCompare(b.kind)), [
        { kind: "dedicated-worker", site: "example.org", gpc: "off" },
        { kind: "frame", site: "example.net", gpc: sample.mode === "gpc" ? "on" : "off" },
        { kind: "service-worker", site: "example.org", gpc: "off" }
      ], sample.id);
    }
    console.log("Matched 27 attributed responses and two worker responses with uncertain attribution.");
  } else if (passages) {
    const { claimChecks } = load("v3/online/claim-check");
    const report = analyze(result);
    assert.equal(evidence.intent.version, "sbl-online/11");
    assert.deepEqual(evidence.discovery.map(d => d.visit.document), ["entry", "notice"]);
    assert.equal(report.observed, fictional ? 10 : 12);
    const checks = claimChecks(result, report);
    const byKind = Object.fromEntries(checks.map(c => [c.kind, c]));
    assert.equal(checks.length, 4);
    assert.deepEqual(Object.fromEntries(checks.map(c => [c.kind, c.status])), {
      "dnt-ads": fictional ? "inconclusive" : "observed", "ga-field": fictional ? "inconclusive" : "scope-unchecked",
      "ga-expiry": fictional ? "inconclusive" : "scope-unchecked", "identity-use": fictional ? "inconclusive" : "outside"
    });
    const direct = check => check.pointers[0].slice(1).split("/").reduce((r, k) => r[k], result);
    if (fictional) {
      assert.ok(checks.every(c => c.test === "scope" && c.document.context.block === 6));
      assert.equal(report.source.statements.length, 0);
      assert.equal(evidence.profiles.some(p => p.round === 3), false);
    } else {
      assert.equal(direct(byKind["dnt-ads"]).route, "google-ads-tag");
      assert.equal(direct(byKind["ga-field"]).destination, "google-analytics.com");
      assert.ok(direct(byKind["ga-field"]).fields.includes("page-title"));
      assert.ok(direct(byKind["ga-expiry"]) > 12 * 86400 + 1);
    }
    for (const variant of ["default", "dnt"]) {
      const visits = log.filter(e => e.phase.phase === "experiment" && e.phase.variant === variant);
      for (const path of ["/", "/gtag/js", "/g/collect"]) {
        const rows = visits.filter(e => e.path === path);
        assert.equal(rows.length, fictional ? 2 : 3);
        assert.ok(rows.every(e => (e.dnt === "1") === (variant === "dnt")));
        if (path === "/g/collect") assert.ok(rows.every(e => e.titleSeen));
      }
    }
    assert.ok(!raw.includes("1903376424"));
  } else if (notice) {
    const report = analyze(result);
    assert.deepEqual(evidence.discovery.map(d => d.visit.document), ["entry", "notice", "vendors", "cookie-notice"]);
    assert.equal(report.observed, 14);
    assert.ok(!raw.includes("1903376424") && !raw.includes("diagnosis") && !raw.includes("measure.js"));
    assert.deepEqual(evidence.discovery.slice(2).map(d => d.visit.detail.review.linkedFrom), [2, 2]);
    const statement = report.source.statements.find(s => s.kind === "dnt-ads");
    if (continued) {
      assert.match(statement.answer, /default 3\/3, with Do Not Track 3\/3/);
      assert.match(statement.answer, /same script pattern had a response/);
      assert.equal(statement.review, true);
    } else if (eventsOnly) {
      assert.match(statement.answer, /default 0\/3, with Do Not Track 0\/3/);
      assert.match(statement.answer, /request paths with Do Not Track 3\/3/);
      assert.match(statement.answer, /No positive default control/);
      assert.equal(statement.review, false);
      assert.ok(!raw.includes("555444333"));
    } else {
      assert.match(statement.answer, /default 3\/3, with Do Not Track 0\/3/);
      assert.match(statement.answer, /consistent with suppression/);
      assert.equal(statement.review, false);
    }
    assert.doesNotMatch(statement.answer, /violat|complian|executed|broke the promise/i);
    assert.equal(statement.date.day, "2026-12-19");
    assert.equal(report.source.statements.find(s => s.kind === "retention").task, "Request records");
    assert.deepEqual(report.source.mentioned, ["Google Analytics"]);
    assert.ok(report.study.untested.some(c => /External vendor/.test(c.title)));
    for (const variant of ["default", "dnt"]) {
      const rows = log.filter(e => e.phase.variant === variant && e.phase.phase === "experiment");
      assert.equal(rows.filter(e => e.path === "/").length, 3);
      assert.ok(rows.filter(e => e.path === "/").every(e => (e.dnt === "1") === (variant === "dnt")));
      assert.equal(rows.filter(e => e.path === "/gtag/js").length, !eventsOnly && (variant === "default" || continued) ? 3 : 0);
      assert.equal(rows.filter(e => e.path === "/pagead/viewthroughconversion/555444333/").length, eventsOnly ? 3 : 0);
    }
    assert.equal(report.source.services[0].name, "Google Ads / DoubleClick");
    assert.match(report.source.services[0].answer, /Coverage is incomplete/);
    assert.equal(report.source.unmatched.length, 0);
    assert.equal(log.filter(e => e.path === "/vendors" && e.host !== "example.org" || e.path === "/forbidden").length, 0);
    assert.ok(report.notes.some(n => n.key === "page-match-entry"));
    for (const profile of evidence.profiles) {
      const { writer, flows } = profile.visits[0].detail.review;
      assert.deepEqual(writer, { source: "external", site: "example.net", appeared: true });
      assert.ok(flows.some(f => f.setsAnalytics && f.site === "example.org"));
      assert.ok(flows.some(f => f.pageMatch && f.site === "example.net" && f.fields.includes("health")));
    }
  } else if (banner) {
    assert.equal(evidence.related, null);
    assert.equal(evidence.discovery[0].visit.control, embedded ? embedded + "-reject" : "reject-all");
    if (embedded) {
      assert.ok(!raw.includes("/consent") && !raw.includes("Optional analytics cookies"));
      const decisions = evidence.profiles.flatMap(p => p.visits).filter(v => v.observed.choice !== null);
      assert.ok(decisions.length > 0 && decisions.every(v => v.control === embedded + "-reject" && v.observed.confirmed !== null));
    }
    const report = analyze(result);
    assert.equal(report.observed, 19);
    assert.match(report.notes.find(n => n.key === "categories").answer, /facebook\.com \(email\)/);
    assert.match(report.notes.find(n => n.key.startsWith("channel-entry-")).answer, /2\/2.*0\/2.*2\/2.*0\/2/);
    assert.equal(report.headline.key, "post");
    assert.match(report.headline.answer, /facebook\.com.*no matching requests after confirmation/);
    assert.ok(report.sequence.every(item => item.stages[0].label === "On arrival"));
    assert.match(report.notes.find(n => n.key === "withdrawal").answer, /1\/1.*0\/1/);
    assert.ok(!log.some(e => e.path === "/forbidden"));
    assert.ok(report.patterns.some(p => p.service === "meta-pixel" && p.thirdParty && p.fields.has("email")));
    for (const [mode, expected] of [["default", 2], ["gpc", 0], ["dnt", 2], ["analytics-off", 0]]) {
      const cell = report.matrix.find(row => row.mode === mode).metrics.collection;
      assert.equal(cell.tested, 2, mode);
      assert.equal(cell.yes, expected, mode);
    }
    const reopens = log.filter(e => e.phase.variant === "analytics-off" && e.phase.role === "reopened" && e.path === "/");
    assert.equal(reopens.length, 2);
    assert.ok(reopens.every(e => e.cookie.includes(savedChoice)));
    const saved = report.all.filter(s => s.mode === "analytics-off" && s.step.role === "reopened");
    assert.equal(saved.length, 2);
    assert.ok(saved.every(s => s.visit.readback === bannerSource && s.usable));
    assert.equal(log.filter(e => e.phase.role === "reopened" && e.path === "/tr/").length, 0);
    assert.equal(log.filter(e => e.phase.variant === "default" && e.phase.phase === "experiment" && e.path === "/tr/").length, 2);
  } else {
    assert.equal(evidence.related, "/pricing");
    assert.deepEqual(evidence.discovery.map(d => d.visit.document), ["entry", "notice", "web-notice", "settings", "opt-out"]);
    assert.equal(log.filter(e => e.phase.phase === "discovery" && e.path === "/").length, 1);
    assert.ok(evidence.discovery[3].visit.notice.statements.some(s => s.kind === "analytics-consent"));
    assert.ok(evidence.discovery[1].visit.notice.statements.some(s => s.kind === "honors-gpc"));
    const report = analyze(result);
    assert.equal(report.headline.key, "identifier");
    assert.equal(report.observed, 52);
    assert.equal(evidence.discovery[4].path, "/en-US" + paths[5]);
    assert.equal(evidence.discovery[4].visit.detail.routedFrom, paths[5]);
    assert.equal(log.filter(e => e.path === paths[5]).length, 1);
    assert.equal(evidence.discovery[3].visit.detail.clauses[0].location, "disclosure");
    assert.ok(report.source.statements.some(s => s.kind === "dnt-metrics" && s.context.location === "disclosure" &&
      s.context.section === "metrics" && /specific section/.test(s.answer)));
    // D5 has a working control, but only a "Field notes" heading. A
    // direct trial confirms the localized path, not a policy attribution.
    assert.equal(evidence.discovery[4].visit.notice.identified, false);
    assert.ok(!report.source.statements.some(s => s.kind === "telemetry-opt-out"));
    const localized = report.source.withheld.find(s => s.statement.kind === "telemetry-opt-out");
    assert.equal(localized.pointer, "/evidence/discovery/4/visit/notice/statements/0");
    assert.match(localized.reasonText, /locale redirect.*reached this path directly.*not verified as a notice/);
    assert.equal(localized.passage.sha256, evidence.discovery[4].visit.detail.clauses[0].sha256);
    const permissions = report.notes.find(n => n.key === "permissions-preference-off");
    assert.match(permissions.answer, repeat ? /at confirmation · 2\/2/ : /at confirmation · 1\/1/);
    assert.match(permissions.answer, /G101\/1 → G111\/0/);
    assert.equal(report.study.untested.some(c => /telemetry/i.test(c.title)), false);
    assert.match(report.notes.find(n => n.key === "telemetry").answer, repeat ? /2\/2.*4\/4/ : /1\/1.*2\/2/);
    const later = log.filter(e => e.phase.variant === "telemetry-off" && e.phase.role === "page" && e.event === "page_view");
    assert.equal(later.length, repeat ? 4 : 2);
    assert.ok(later.every(e => e.cookie.includes("demo-1st-party-data-opt-out=true")));
    assert.deepEqual(report.all.filter(s => !s.usable).map(s => s.id), ["D5"]);
    // D4 also says "Field notes". Its collapsed text remains traceable,
    // but the observed cookie alone cannot make that text a policy.
    assert.equal(evidence.discovery[3].visit.notice.identified, false);
    assert.ok(!report.source.statements.some(s => s.kind === "analytics-consent"));
    const settingsText = report.source.withheld.find(s => s.statement.kind === "analytics-consent");
    assert.equal(settingsText.pointer, "/evidence/discovery/3/visit/notice/statements/0");
    assert.equal(settingsText.passage.sha256, evidence.discovery[3].visit.detail.clauses[0].sha256);
    assert.match(settingsText.reasonText, /not verified as a notice/);
    assert.ok(report.all.some(s => s.mode === "default" && s.profile >= 0 && s.firstInProfile &&
      s.step.document === "entry" && s.usable && s.visit.observed.before.gaPresent));
    assert.ok(log.every(r => [...paths, "/en-US" + paths[5], "/measure.js", "/static.gif", "/g/collect", "/favicon.ico"].includes(r.path)));
    const trials = v => evidence.profiles.filter(p => p.variant === v);
    assert.equal(trials("analytics-off").length, 2);
    for (const variant of ["preference-off", "gpc-analytics-off", "telemetry-off"]) {
      assert.equal(trials(variant).length, repeat ? 2 : 1);
      if (repeat) assert.deepEqual(trials(variant)[1].visits.slice(-2).map(v => v.document), ["related", "entry"]);
    }
    for (const p of trials("preference-off")) {
      assert.equal(p.visits[0].observed.before.mode.ads, false);
      assert.equal(p.visits[0].detail.confirmedMode.ads, true);
      assert.equal(p.visits[1].observed.before.gcl, true);
    }
    for (const p of trials("telemetry-off")) {
      assert.ok(p.visits[0].observed.after.ttl.optOut > 31535000);
      assert.ok(p.visits[0].detail.optOutSecure);
    }
    for (const p of trials("analytics-off")) {
      const [first, next] = p.visits.map(v => v.observed);
      const rows = log.filter(e => e.phase.variant === p.variant && e.phase.round === p.round);
      const field = rows.find(e => e.event === "form_start");
      const scroll = rows.find(e => e.event === "scroll");
      assert.ok(field && scroll && scroll.at - field.at > 7500 && scroll.cookie.includes(before));
      assert.ok(rows.every(e => e.phase.role === "settings" || !e.event));
      assert.ok(!first.gaps.length && !next.gaps.length);
      assert.ok(first.after.ttl.consent > 15724000 && p.visits[0].detail.choiceSecure);
      assert.ok(p.visits[0].detail.initiators.some(a => a.site === "example.net" && a.source &&
        a.target === "example.org" && first.requests.some(r => r.position === a.request && r.firstField === "analytics-no")));
      assert.ok(first.confirmed && first.scroll - first.confirmed >= 6000 && next.before.analytics === false);
      assert.ok(first.requests.some(r => r.firstField === "analytics-no" && r.responded < first.save && r.started >= first.choice));
      assert.ok(first.requests.some(r => r.events.includes("scroll") && r.wire?.refused && r.client !== first.before.ga &&
        r.wire.ga === first.before.ga && r.started >= first.scroll && r.delivery === "response"));
    }
    for (const v of ["default", "gpc", "dnt", ...(repeat ? [] : ["gpc-header", "dnt-header"])]) {
      const rows = log.filter(e => e.phase.phase === "experiment" && e.phase.variant === v && e.path === "/");
      assert.equal(rows.length, v.endsWith("header") ? 1 : 2);
      assert.ok(rows.every(r => (r.gpc === "1") === sendsGpc(v) && (r.dnt === "1") === sendsDnt(v)));
      assert.equal(log.filter(e => e.phase.phase === "experiment" && e.phase.variant === v && e.event === "page_view").length,
        v === "default" ? 4 : v.endsWith("header") ? 2 : 0);
    }
    assert.ok(trials("markers")[0].visits.every(v => v.observed.requests.some(r => r.queryMarker && r.fragmentMarker)));
    assert.ok(trials("preference-off")[0].visits[0].observed.requests.some(r => r.firstField === "preference-no"));
  }
  // Publish only fixed counters from the independent receiving socket. The
  // visit ordinal comes from the test driver. No request data leaves it.
  let counts;
  if (withCounts) {
    const rows = Array.from({ length: phase.number }, (_, index) => {
      const requests = log.filter(e => e.phase.number === index + 1);
      const count = path => requests.filter(e => e.path === path).length;
      return {
        visit: index + 1, home: count("/"),
        gpc: requests.filter(e => e.path === "/" && e.gpc === "1").length,
        dnt: requests.filter(e => e.path === "/" && e.dnt === "1").length,
        refused: requests.filter(e => e.path === "/" && e.cookie.includes(savedChoice)).length,
        pageViews: requests.filter(e => e.event === "page_view").length,
        ...(passages ? { titles: requests.filter(e => e.path === "/g/collect" && e.titleSeen).length } : {}),
        // Preserve counts by fixture, never the submitted body, URL or values.
        ...(parameters ? { inputs: inputCounts(requests) } : {}),
        ...(partialFields ? { clarity: count("/collect"), zaraz: count("/cdn-cgi/zaraz/t") } : {}),
        scrolls: requests.filter(e => e.event === "scroll").length,
        tag: count("/gtag/js"), conversion: count("/pagead/viewthroughconversion/555444333/"), pixel: count("/tr/"),
        page: count("/api/event"), frame: count("/matomo.php"), worker: count("/api/send"), forbidden: count("/forbidden")
      };
    });
    assert.ok(rows.every(r => r.forbidden === 0));
    counts = { schema: "sbl-loopback-counts/1", studySha256: createHash("sha256").update(raw).digest("hex"), rows };
  }
  // Only a complete, checked fixture belongs in a rehearsal packet.
  if (output && !exercise) await writeFile(output, raw, { mode: 0o600, flag: "wx" });
  if (counts) await writeFile(output + ".receiver.json", JSON.stringify(counts, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  console.log("Independent HTTPS receiver and offline recomputation passed.", phase.number, "visits.");
}

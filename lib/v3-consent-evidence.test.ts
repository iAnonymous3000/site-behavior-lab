import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { onetrustObservedState, tcfObservedState, type TcfApiReadOutcome } from "./consent-verification";
import { makeSyntheticReportV3 } from "./v3-test-fixtures";
import { toPublicScanReportV3 } from "./v3/public-report";
import { evaluateConsentVerificationV3, type RawConsentApisSnapshotV3 } from "./v3/probes/consent-probe";
import { emptyConsentApisV3, installConsentApiRuntimeV3, readConsentApisV3 } from "./v3/scanner/consent-apis";
import { runConsentPhaseInPage, verifyConsentChoiceV3 } from "./v3/scanner/consent-phase";

const verify = (apis: RawConsentApisSnapshotV3, value?: string) => evaluateConsentVerificationV3({
  mode: "reject-all", clicked: true, clickedAtMs: 1, googleConsentMode: [], apis,
  rawCmpCookies: value ? [{
    name: "OptanonConsent", value, domain: "site.example", path: "/", appliesToPage: true
  }, {
    name: "OptanonAlertBoxClosed", value: "2026-05-16T08:00:00.000Z", domain: "site.example", path: "/", appliesToPage: true
  }] : [],
  pageHostname: "site.example"
});

test("TCF requires matching purposes and both legal bases, subject to publisher restrictions", () => {
  const states = { "accepted-all": "granted", "rejected-all": "denied", partial: "mixed", unknown: "unknown" };
  for (const publisherRestrictions of ["none", "present", "unknown"] as const) {
    for (let mask = 0; mask < 16; ++mask) {
      const tcf: Extract<TcfApiReadOutcome, { status: "read" }> = {
        status: "read", gdprApplies: true, eventStatus: "useractioncomplete",
        purposeConsents: { 1: !!(mask & 1), 11: !!(mask & 2) },
        purposeLegitimateInterests: { 1: !!(mask & 4), 11: !!(mask & 8) },
        publisherRestrictions
      };
      const result = verify({ ...emptyConsentApisV3(), tcf: { present: true, ...tcf } });
      assert.equal(result.tcf.state, states[tcfObservedState(tcf)]);
      if (mask === 0) assert.equal(result.consistency, "verified");
      if (mask === 4 || (publisherRestrictions !== "none" && mask === 3)) {
        assert.equal(result.consistency, "inconclusive");
      }
      assert.doesNotMatch(JSON.stringify(result), /purpose|publisher|legitimate/i);
    }
  }
  const missing: (Record<string, boolean> | undefined)[] = [undefined, { 1: false }, { 1: false, 3: false }];
  for (const purposeLegitimateInterests of missing) {
    const result = verify({ ...emptyConsentApisV3(), tcf: {
      present: true, eventStatus: "tcloaded", gdprApplies: true,
      purposeConsents: { 1: false }, purposeLegitimateInterests, publisherRestrictions: "none"
    } });
    assert.equal(result.tcf.state, "unknown");
    assert.equal(result.consistency, "inconclusive");
  }
});

test("consent defaults, optional categories and conflicting v2 signals do not verify refusal", () => {
  const state = (cookie: string) => evaluateConsentVerificationV3({
    mode: "reject-all", clicked: true, clickedAtMs: 1, googleConsentMode: [], apis: emptyConsentApisV3(),
    rawCmpCookies: [{ name: "CookieConsent", value: cookie, domain: "site.example", path: "/", appliesToPage: true }],
    pageHostname: "site.example"
  });
  assert.equal(state("{stamp:'-1',marketing:false,statistics:false}").consistency, "inconclusive");
  assert.equal(state("{stamp:'ok',necessary:true,marketing:false,statistics:false,preferences:true}").consistency, "inconclusive");
  assert.equal(state("{stamp:'ok',necessary:true,marketing:false,statistics:false,preferences:false}").consistency, "verified");
  assert.equal(verify(emptyConsentApisV3(), "groups=base:1,ads:0&interactionCount=0").consistency, "inconclusive");
  for (const flag of ["adPersonalization", "adUserData"]) {
    const result = evaluateConsentVerificationV3({
      mode: "reject-all", clicked: true, clickedAtMs: 1, apis: emptyConsentApisV3(), rawCmpCookies: [], pageHostname: "site.example",
      googleConsentMode: [{ adStorage: "denied", analyticsStorage: "denied", adPersonalization: "denied",
        adUserData: "denied", startedAtMs: 500, [flag]: "granted" }]
    });
    assert.equal(result.consistency, "inconclusive");
  }
});

test("custom OneTrust IDs, repeated IDs and ambiguous active groups never get C0001 semantics", () => {
  for (const [groups, expected] of [
    ["base:1,analytics:0,ads:0", "denied"], ["base:1,analytics:1,ads:1", "granted"],
    ["base:1", "unknown"], ["X:1,Y:1,Z:0", "unknown"], ["X:1,X:0", "unknown"],
    ["base:1,bad", "unknown"], ["base:1,ads:0&groups=base:1,ads:1", "unknown"]
  ]) {
    const value = "groups=" + encodeURIComponent(groups) + "&interactionCount=1";
    const result = verify(emptyConsentApisV3(), value);
    assert.equal(result.cmpCookies[0].state, expected);
    const reference = onetrustObservedState(value);
    if (reference.parsed && !groups.includes("&")) {
      assert.equal(reference.observed, expected === "denied" ? "rejected-all" : expected === "granted" ? "accepted-all" : "unknown");
    }
  }
});

test("browser consent APIs use captured own data and bounded clocks, with only projected evidence reaching the host", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(installConsentApiRuntimeV3);
  await page.goto("data:text/html,test");
  await page.evaluate(`(() => {
    window.__tcfapi = (_, __, cb) => {
      const consents = Object.create({2:true});
      consents[1]=false;
      Object.defineProperty(consents, "3", {get(){throw Error("getter read")}});
      consents[11]=false;
      cb({gdprApplies:true,eventStatus:"useractioncomplete",tcString:"private",
        purpose:{consents,legitimateInterests:{1:false,11:false}}},true);
      cb({gdprApplies:false},true);
    };
    window.__uspapi = (_,__,cb) => cb({uspString:"1YNN"},true);
    window.__gpp = (_,cb) => cb({gppString:"private", applicableSections:[7,8,-1]});
    const never=()=>{throw Error("ambient primitive")};
    window.Promise=window.setTimeout=window.clearTimeout=Object.values=Object.getOwnPropertyDescriptor=never;
  })()`);
  const apis = await readConsentApisV3(page);
  assert.deepEqual(apis.tcf.purposeConsents, { "1": false, "11": false });
  assert.deepEqual(apis.gpp.applicableSections, [7, 8]);
  assert.equal(apis.usp.uspString, "1YNN");
  assert.doesNotMatch(JSON.stringify(apis), /private/);
  assert.equal(verify(apis).consistency, "verified");
  await page.evaluate("window.__tcfapi=()=>{}; window.__gpp=()=>{}; void 0");
  const incomplete = await readConsentApisV3(page);
  assert.equal(incomplete.incomplete, true);
  assert.equal(verify(incomplete, "groups=base:1,ads:0").consistency, "unavailable");
});

test("ordinary choices about recipes and consent forms are separate from cookie controls", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const [context, accept, reject, detected] of [
    ["Recipe submissions. Review recipes for chocolate chip cookies.", "Accept all", "Reject all", false],
    ["Participation requests. Choose how to respond to all pending consent forms.", "Accept all", "Reject all", false],
    ["Cookie choices. Save your preferences for optional cookies.", "Accept all", "Reject all", true],
    ["Wir verwenden Cookies.", "Alle akzeptieren", "Alle ablehnen", true],
    ["Nous utilisons des cookies.", "Tout accepter", "Tout refuser", true],
    ["Cookieを使用しています。", "すべて許可", "すべて拒否", true],
    ["Utilizamos cookies.", "Aceptar todas", "Rechazar todas", true]
  ] as const) {
    await page.setContent(`<section role="dialog"><p>${context}</p><button>${accept}</button><button>${reject}</button></section>
      <script>window.clicks = 0; document.onclick = () => window.clicks++</script>`);
    for (const mode of ["observe", "reject-all", "accept-all"] as const) {
      if (detected && accept === "Accept all" && mode !== "observe") continue;
      const { consent } = await runConsentPhaseInPage(page, mode, async () => 100);
      assert.equal(consent.banner.detected, detected, context);
      assert.equal(consent.banner.hasFirstLayerAccept, detected, context);
      assert.equal(consent.banner.hasFirstLayerReject, detected, context);
      assert.equal(consent.interaction.clicked, false);
      assert.equal(await page.evaluate("window.clicks"), 0);
    }
  }
});

test("pre-3.23 consent verdicts are withheld without rewriting the recorded signal or click", () => {
  const report = makeSyntheticReportV3();
  report.provenance.scannerVersion = "sbl-v3.22.0";
  const arm = report.leadArm;
  arm.conditions.consentMode = arm.consent.mode = "reject-all";
  arm.consent.interaction = { attempted: true, clicked: true, layer: 1, clickedAtMs: 1 };
  arm.consent.verification = verify(emptyConsentApisV3(), "groups=base:1,ads:0&interactionCount=1");
  assert.equal(toPublicScanReportV3(report).leadArm.consent.verification.consistency, "verified");
  const view = toPublicScanReportV3(report, "display").leadArm.consent;
  assert.equal(view.verification.reason, "recorded-by-older-scanner");
  assert.equal(view.verification.consistency, "unavailable");
  assert.equal(view.interaction.clicked, true);
  assert.equal(arm.consent.verification.consistency, "verified");
});

test("only a single active decision can qualify a consent cookie, never embedded parameters or defaults", () => {
  const closed = { name: "OptanonAlertBoxClosed", value: "2026-05-16T08:00:00.000Z" };
  const value = "groups=C0001%3A1%2CC0002%3A0";
  const active = { name: "OptanonConsent", value: value + "&interactionCount=1" };
  const state = (...items: { name: string; value: string }[]) => evaluateConsentVerificationV3({
    mode: "reject-all", clicked: true, clickedAtMs: 1, googleConsentMode: [], apis: emptyConsentApisV3(),
    rawCmpCookies: items.map(cookie => ({ ...cookie, domain: "site.example", path: "/", appliesToPage: true })),
    pageHostname: "site.example"
  });
  assert.equal(state(active, closed).consistency, "verified");
  for (const cookies of [
    [active], [active, closed, closed], [closed, { ...active, value }],
    [active, { ...closed, value: "invalid" }],
    [closed, { ...active, value: active.value + "&other=%ZZ" }],
    [closed, { ...active, value: value + "&interactionCount=%2531" }],
    [closed, { ...active, value: value + "&embedded=a%26interactionCount%3D1" }],
    [closed, { ...active, value: value + "&interactionCount=1&interactionCount=2" }],
    [closed, { ...active, value: "nested=" + encodeURIComponent(active.value) }],
    [closed, { ...active, value: value + "&%67roups=C0001:1&interactionCount=1" }]
  ]) assert.equal(state(...cookies).consistency, "inconclusive");
  const bot = (value: string) => state({ name: "CookieConsent", value });
  for (const raw of ["{marketing:false,statistics:false}", "{stamp:'-1',marketing:false,statistics:false}",
    "{stamp:'%ZZ',necessary:true,marketing:false,statistics:false}",
    "{stamp:'valid',preferences:false}", "{stamp:'valid',necessary:false,marketing:false,statistics:false}"]) {
    assert.equal(bot(raw).cmpCookies[0].state, "unknown", raw);
  }
  assert.equal(bot("{stamp:'valid',necessary:true,marketing:false,statistics:false}").consistency, "verified");
  assert.equal(bot("{stamp:'valid',necessary:true,marketing:true,statistics:false}").cmpCookies[0].state, "mixed");
  assert.doesNotMatch(JSON.stringify(state(active, closed)), /C0001|AlertBox|interactionCount|2026-05/);
});

test("vendor control labels can be observed without authorizing a choice", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const [accept, reject, recognized] of [
    ["Accept", "Reject", true], ["I accept", "Refuse", true], ["Allow", "Deny", true],
    ["Accept cookies", "Reject cookies", true], ["Partner list", "More options", false]
  ] as const) {
    await page.setContent(`<button id="onetrust-accept-btn-handler">${accept}</button>
      <button id="onetrust-reject-all-handler">${reject}</button>
      <script>window.clicks = 0; document.onclick = () => window.clicks++</script>`);
    for (const mode of ["reject-all", "accept-all"] as const) {
      await page.evaluate("window.clicks = 0");
      const { consent } = await runConsentPhaseInPage(page, mode, async () => 100);
      assert.equal(consent.banner.hasFirstLayerAccept, recognized);
      assert.equal(consent.banner.hasFirstLayerReject, recognized);
      assert.equal(consent.interaction.clicked, false);
      // Opening the pre-existing settings entry is not a consent choice.
      const opensSettings = mode === "reject-all" && reject === "More options";
      assert.equal(consent.banner.hasSettingsEntry, reject === "More options");
      assert.equal(await page.evaluate("window.clicks"), opensSettings ? 1 : 0, `${mode}: ${reject}`);
    }
  }
});

test("platform fallback respects eligible hosts, applicable cookies and selector priority", () => {
  const check = (host: string, options: { blocked?: boolean; worker?: boolean; selector?: string; cookie?: string; domain?: string } = {}) => {
    const arm = makeSyntheticReportV3().leadArm;
    arm.consent.banner.cmp = options.selector ?? null;
    const row = arm.network[0];
    arm.network = [{ ...row, domain: host, fromServiceWorker: options.worker ?? false,
      shields: { ...row.shields, blocked: options.blocked ?? false } }];
    verifyConsentChoiceV3(arm, emptyConsentApisV3(), {
      cmpCookiePageHostname: "site.example",
      rawCmpCookies: !options.cookie ? [] : [{ name: "CookieConsent", value: options.cookie,
        path: "/", appliesToPage: true, domain: options.domain ?? "site.example" }]
    });
    return arm.consent.banner.cmp;
  };
  assert.equal(check("cdn.cookielaw.org"), "OneTrust");
  assert.equal(check("cdn.cookielaw.org", { selector: "TrustArc" }), "TrustArc");
  assert.equal(check("cdn.cookielaw.org", { blocked: true }), null);
  assert.equal(check("cdn.cookielaw.org", { worker: true }), null);
  assert.equal(check("notcookielaw.org"), null);
  assert.equal(check("transcend.io."), "Transcend");
  assert.equal(check("consentmanager.mgr.consensu.org"), "ConsentManager");
  assert.equal(check("fundingchoicesmessages.google.com"), "Google Funding Choices");
  const cookie = "{stamp:'valid',necessary:true,marketing:false,statistics:false}";
  assert.equal(check("example.org", { cookie }), "Cookiebot");
  assert.equal(check("example.org", { cookie: "yes" }), null);
  assert.equal(check("example.org", { cookie, domain: "other.example" }), null);
});

test("observe links and form controls without submitting them or hiding an actionable refusal", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const controls of [
    '<form><button>Accept All</button><input type="submit" value="Reject All"></form>',
    '<form><button><span id="onetrust-accept-btn-handler">Accept All</span></button><button id="onetrust-reject-all-handler">Reject All</button></form>',
    '<button>Accept All</button><a role="button" href="/leave">Reject All</a>'
  ]) {
    await page.setContent(`<section role="dialog">Cookie choices ${controls}</section>
      <script>window.clicks = 0; document.onclick = () => window.clicks++</script>`);
    for (const mode of ["observe", "reject-all", "accept-all"] as const) {
      if (mode === "accept-all" && controls.startsWith("<button>")) continue;
      const { consent } = await runConsentPhaseInPage(page, mode, async () => 100);
      assert.equal(consent.banner.detected, true, controls);
      assert.equal(consent.banner.hasFirstLayerAccept, true);
      assert.equal(consent.banner.hasFirstLayerReject, true);
      assert.equal(consent.interaction.clicked, false);
      assert.equal(await page.evaluate("window.clicks"), 0);
      if (controls.includes("onetrust")) assert.equal(consent.banner.cmp, "OneTrust");
    }
  }
  const refusal = '<section role="dialog">Cookie choices <a role="button" href="/leave">Reject All</a>';
  await page.setContent(refusal + `<button onclick="this.nextElementSibling.hidden=false">Cookie settings</button>
    <button hidden onclick="document.title='saved'">Reject All</button></section>`);
  const { consent } = await runConsentPhaseInPage(page, "reject-all", async () => 100);
  assert.equal(consent.interaction.layer, 2);
  assert.equal(await page.title(), "saved");
  await page.route("**/*", route => route.fulfill({ contentType: "text/html",
    body: refusal + `</section><iframe srcdoc="<p>Cookie choices</p><button>Reject All</button>"></iframe>` }));
  await page.goto("https://fixture.example/");
  const frame = await runConsentPhaseInPage(page, "reject-all", async () => 100);
  assert.equal(frame.consent.interaction.clicked, true);
  assert.equal(frame.consent.interaction.layer, 1);
});

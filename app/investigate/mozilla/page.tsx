import { SiteChrome } from "@/app/_components/site-chrome";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { SOURCE_REPOSITORY_URL } from "@/lib/site-navigation";
import { sitePagesBasePath } from "@/lib/site-url";
import { CONDITION, resultText } from "@/lib/v3/journey/findings";
import { publishedStudies, studyAssets } from "@/lib/v3/mozilla-study";
import { Explorer } from "./explorer";
import s from "../investigate.module.css";
import c from "./study.module.css";

export const dynamic = "force-static";
export const metadata = publicPageMetadata({
  path: "/investigate/mozilla/",
  title: "What happened after declining Analytics on mozilla.org?",
  description: "Follow 90 signed-out browser visits. Compare an open settings page with a new document, inspect outgoing cookies and verify the counts offline."
});

const bedrock = "https://github.com/mozilla/bedrock/blob/78b92e28e7e1ad3d5b9c3fb0b17363d8144b2a00/";
const website = "https://www.mozilla.org/en-US/";
const privacy = website + "privacy/websites/";
type Study = ReturnType<typeof studyAssets>;

function Results({study}: {study:Study}) {
  const first = study.result.controls.filter(r=>r.page===1 && r.variant!=="markers");
  return <div className={s.controlGrid} tabIndex={0} role="region" aria-label="Home and VPN results by condition">
    <table>
      <caption>Visits with a matching response out of visits tested</caption>
      <thead><tr><th scope="col">Starting condition</th><th scope="col">Home<br />GA4 view</th>
        <th scope="col">VPN<br />GA4 view</th><th scope="col">VPN<br />Account flow</th><th scope="col">VPN<br />Stripe POST</th>
      </tr></thead>
      <tbody>{first.map(home=>{
        const vpn=study.result.controls.find(r=>r.page===2 && r.variant===home.variant)!;
        const cells=[home.cells.find(k=>k.key==="pageView")!,...vpn.cells.filter(k=>["pageView","account","stripe"].includes(k.key))];
        const p=study.file.profiles.findIndex(p=>p.variant===home.variant);
        const index=study.file.profiles[p].visits.findIndex(o=>o.page===2);
        return <tr key={home.variant}><th scope="row"><a href={"#trial-controls-"+(p+1)+"-"+(index+1)}>{CONDITION[home.variant]}</a></th>
          {cells.map((cell,i)=><td key={i} className={cell.yes ? c.observed : c.absent}>{resultText(cell)}</td>)}</tr>;
      })}</tbody>
    </table>
  </div>;
}

function Downloads({studies,base}:{studies:Study[];base:string}) {
  return <section id="verify">
    <h2>Check the records yourself</h2>
    <p>Each plan lists the pages and controls. Observations contain only selected fields and profile-local aliases.
      The findings give the counts and paths back to those observations. Select any file to download it
      or use the <a href={base+"/investigate/mozilla/index.json"}>machine-readable index</a>.</p>
    <div className={c.files}>
      {studies.map(row=><div key={row.id}>
        <h3>{row.title}</h3>
        <div className={s.kicker}>{row.result.plannedVisits} visits · {row.result.profiles} profiles</div>
        {row.files.map(f=><div key={f.name}>
          <a href={base+"/investigate/mozilla/"+f.name} download={f.name}>{f.label} (JSON)</a>
          <span> · {Math.ceil(f.size/1024)} KiB</span>
          <details><summary>SHA-256</summary><code>{f.sha256}</code></details>
        </div>)}
      </div>)}
    </div>
    <p>Download the six observation and plan files to the same folder. Save the{" "}
      <a href={SOURCE_REPOSITORY_URL+"/blob/main/scripts/verify-mozilla-study.mjs"}>standalone verification script</a>
      {" "}there, review it and run the command below with Node 26 from that folder. It checks the digests, visits,
      request fields and counts without contacting a website or importing the Lab.</p>
    <code className={c.command}>node verify-mozilla-study.mjs .</code>
    <p>You can also open each observation file in the <a href={base+"/investigate/"}>private viewer</a>.
      A digest detects a change to the file. It cannot authenticate a browser run. For a new measurement,
      follow the <a href={SOURCE_REPOSITORY_URL+"/tree/main/docs/experiments"}>replication guide</a>.</p>
  </section>;
}

export default function MozillaStudy() {
  const studies = publishedStudies.map(studyAssets);
  const [controls] = studies;
  const base = sitePagesBasePath();
  return <SiteChrome activeSection="/investigate/" shellClassName="da">
    <article className={s.desk+" "+c.study} id="report">
      <header className={c.intro}>
        <div className={s.kicker}><a href={base+"/investigate/"}>Investigate</a> / mozilla.org · 20 Dec 2026 UTC</div>
        <h1>What happened after declining Analytics on mozilla.org?</h1>
        <p>In both tests, Mozilla’s settings page confirmed the refusal. More than six seconds later, the browser
          sent scroll events to <strong>gtm.mozilla.org</strong> with the old analytics cookie attached.
          When we reopened the same page and scrolled again, we saw no such requests.</p>
        <div className={c.scope}>90 visits · 32 fresh profiles · United States as reported by the pages · Signed out · Desktop Chromium</div>
        <nav className={s.links} aria-label="Investigation sections">
          <a href="#choice">Trace the refusal</a><a href="#conditions">Compare controls</a>
          <a href="#verify">Download and verify</a><a href="#evidence">Inspect visits</a>
        </nav>
      </header>
      <section id="choice">
        <h2>What did the form reveal before Save?</h2>
        <p>On the <a href={privacy+"cookie-settings/"}>cookie settings page</a>, both optional categories started
          at “I Agree” in all ten fresh settings trials without GPC or DNT. Before any choice, all ten had an analytics
          cookie and a Google Analytics 4 (GA4) page view with a response. The page reported that consent was
          not required in this region. The recognized banner was hidden.</p>
        <p>The <a href={bedrock+"l10n/en/privacy/cookie-settings.ftl#L40"}>Analytics description</a> says
          that collection and Analytics cookies depend on consent. We found the sentence in the document text.
          It was outside the visible text sample at load. The regional default matters when interpreting that wording.</p>
        <p>After turning off Preference alone, we recorded GA4 responses on both homepage visits
          and both VPN page visits. None of those four visits recorded the Tag Manager script
          <code> /gtm.js</code>. The <a href="#trial-controls-5-3">first</a> and
          {" "}<a href="#trial-controls-22-3">second</a> trials do not explain why it was missing.</p>
        <ol className={c.timeline}>
          <li><h3>Choose Analytics off</h3>
            <p>All four Analytics-first trials sent a <code>form_start</code> identifying <code>cookie-radio-analytics-no</code> with
              the page view’s client ID. The responses arrived before Save in two trials.
              In the <a href="#trial-controls-9-1">other two</a> we never saved.</p></li>
          <li><h3>Change the first field</h3>
            <p>In four Preference-first trials the event named the Preference control, even when we then
              <a href="#trial-controls-10-1"> declined both</a>. Two <a href="#trial-controls-8-1">scroll-only controls</a> produced
              no form start. The event discloses a field interaction. It cannot tell us the final saved choice.
              See <a href="https://support.google.com/analytics/answer/9216061/">Google’s event definitions</a>.</p></li>
          <li><h3>Save, confirm and wait</h3>
            <p>In the two Analytics-only refusals we verified the success message and the saved refusal cookie.
              The page changed its analytics storage command to denied. After another six seconds we deliberately scrolled.
              The first later scroll requests started about <a href="#trial-controls-4-1">6.42 seconds</a> and
              <a href="#trial-controls-23-1"> 6.41 seconds</a> after confirmation.</p></li>
          <li><h3>Reopen in the same profile</h3>
            <p>Both <a href="#trial-controls-4-2">new documents</a> kept the refusal and the earlier analytics cookie.
              We reached the bottom of both pages and observed zero GA4 requests during those windows.</p></li>
        </ol>
        <h2>Why the old cookie matters</h2>
        <p>The event’s client ID changed. The identifier in the browser’s outgoing <code>_ga</code> cookie
          stayed the same. In each profile, four later requests carried the old identifier and the refusal together.
          Each received HTTP 200. These are the observations from <a href="#trial-controls-4-1">profile 4</a>.</p>
        <div className={s.controlGrid} tabIndex={0} role="region" aria-label="Client and cookie changes in profile 4">
          <table><caption>Two identifiers on the same browser request</caption>
            <thead><tr><th scope="col">GA4 request</th><th scope="col">Client ID (cid)</th><th scope="col">Cookie ID</th>
              <th scope="col">Refusal</th><th scope="col">gcs / npa</th></tr></thead>
            <tbody>
              <tr><th scope="row">Initial page view</th><td>ID 1</td><td>ID 1</td><td>Not recorded</td><td>G101 / 1</td></tr>
              <tr><th scope="row">Later scroll</th><td>ID 2</td><td>ID 1</td><td>Yes</td><td>G100 / 1</td></tr>
              <tr><th scope="row">Reopened page</th><td colSpan={4}>No matching collection request</td></tr>
            </tbody>
          </table>
        </div>
        <p>In both trials, the 25% event came <strong>before</strong> Save. Later GET requests carried 50%, 75% and 90%.
          The later POST carried 75% and 90%. We count requests separately from unique scroll depths.</p>
        <p className={c.caution}>Google describes <a href="https://support.google.com/google-ads/answer/13802165">measurement pings under denied storage</a>
          {" "}and the <a href="https://support.google.com/analytics/answer/11593727">client identifier in _ga</a>.
          A browser can attach a cookie automatically. We cannot tell whether a script read that cookie,
          whether Mozilla linked the events or whether Google received the identifiers.</p>
      </section>
      <section id="conditions">
        <h2>Which controls changed later visits?</h2>
        <p>Each row compares two new profiles. We loaded the <a href={website}>homepage</a> and
          <a href={website+"products/vpn/"}> VPN sales page</a> in opposite orders. When a setting was saved, we
          checked it on reopening before measuring these pages. Select a row label to see its first VPN visit.</p>
        <Results study={controls} />
        <p>GPC means Global Privacy Control. DNT means Do Not Track. We simulated each with a request header
          and a browser property. With the headers alone, both pages still sent page views in both trials.
          With each paired signal, page views stopped while account and Stripe traffic continued.</p>
        <h3>Analytics, advertising and telemetry</h3>
        <p>In both <a href="#trial-controls-5-1">Preference-only refusals</a>, Analytics stayed on. Three Google
          commands changed from denied to granted and remained granted on reopening.
          They cover ad storage, ad user data and ad personalization. The request fields changed from
          G101 / 1 to G111 / 0. A <a href="https://support.google.com/tagmanager/answer/7549390">conversion-linker key</a>
          {" "}appeared. This is evidence of permission settings. We cannot infer ad delivery or a sale.</p>
        <p>Mozilla’s <a href={bedrock+"media/js/base/consent/utils.es6.js#L141-L162"}>consent helper</a> connects
          these settings to Analytics. The <a href={privacy+"data-preferences/"}>first-party data preference</a>
          {" "}is separate. Both <a href="#trial-controls-6-2">telemetry opt-outs</a> persisted.
          The three measured channels continued. This test does not identify Glean submissions.</p>
        <h3>Two contacts before checkout</h3>
        <p>In all six default, GPC and DNT VPN visits, the browser sent campaign and entry-point fields to
          <code> accounts.firefox.com/metrics-flow</code>. Three returned values matched parameters on both
          payment links in each visit. We compared them in memory. A field named <code>deviceId</code> cannot
          establish hardware identification. No checkout link was clicked.</p>
        <p>In those same visits, the page loaded Stripe.js and the browser sent a POST to <code>m.stripe.com/6</code>.
          The browser held two site cookies and a Stripe-domain cookie. <a href="https://docs.stripe.com/risk/fraud/advanced-fraud-detection">Stripe describes fraud detection</a>
          {" "}as the purpose of that endpoint. Our measurement establishes contact before payment.
          It does not identify the risk inputs. After an Analytics refusal, both links remained without the flow
          parameters and neither flow appeared on the subsequent VPN visits.</p>
        <p>Compare Mozilla’s <a href={bedrock+"media/js/base/gtm/gtm-snippet.es6.js#L112-L160"}>tag loader</a>,
          {" "}<a href={bedrock+"media/js/base/fxa-product-button-consent.es6.js"}>account loader</a> and
          {" "}<a href={bedrock+"media/js/products/shared/stripe-consent.es6.js"}>Stripe loader</a>.
          These sources support a possible explanation. We have no proof that the entire deployed build matched that revision.</p>
      </section>
      <section>
        <h2>How much did the page matter?</h2>
        <p>In the default profiles both home and VPN page views carried the same client alias within each
          profile. The requests included the page location and title, a session field, screen size,
          browser language and platform. Their destination was Mozilla’s same-site collector.
          There was also a separate script request to <code>www.googletagmanager.com</code>.
          We cannot infer the contents of one request from the other.</p>
        <p><a href="#trial-controls-13-1">Synthetic URL markers</a> let us check the page location without
          using anyone’s information. The query marker appeared on all four tested page views. The fragment
          marker never appeared in a decoded analytics location field.</p>
        <p>We also checked <a href={website+"about/"}>About</a>, the <a href={website+"privacy/"}>general privacy page</a>
          {" "}and the <a href={privacy}>website notice</a> in four more profiles. About and general privacy sent
          page views on both default visits. The <a href="#trial-notices-1-3">website notice</a> sent none.
          Under DNT we saw no page views on any of the three pages.</p>
        <p>The notice’s DNT statement refers to tools in its Metrics section. We found the statement in the
          document text on all four visits. Google Analytics stopped in our paired DNT tests. Whether the separate
          <a href={bedrock+"media/js/base/fxa-product-button.es6.js"}> account flow</a> falls within the intended scope
          is a question for Mozilla. This test cannot determine legal compliance.</p>
        <h2>What can a visitor do?</h2>
        <p>In the two <a href="#trial-controls-7-1">combined trials</a>, we set GPC before visiting cookie settings,
          declined Analytics, saved and reopened the page. We saw none of the three measured flows during the form
          visit or on the later pages. The separate first-party data setting covers Glean. Browser implementations,
          regions and future visits can differ.</p>
        <p><strong>Refusing Analytics left existing cookies in place.</strong> In two additional profiles we visited
          the VPN page first, then refused Analytics. In both <a href="#trial-withdrawal-1-4">later homepage requests</a>
          {" "}the browser still sent the earlier analytics identifier and both Stripe cookie names with the refusal.
          We compared only the names of the Stripe cookies. Clearing site data can also remove the saved choice.</p>
        <p>The browser showed about 182 days for the saved choice, 400 days for <code>_ga</code>, 365 days
          for <code>__stripe_mid</code> and 30 minutes for <code>__stripe_sid</code>. These are approximate
          browser lifetimes. Server retention is unknown.</p>
        <h3>Questions for the site operator</h3>
        <ul>
          <li>Can privacy settings be excluded from automatic form measurement?</li>
          <li>Can listeners stop at confirmation and previously issued cookies be kept off denied-state requests?</li>
          <li>Why does keeping Analytics on change all three advertising settings? Can the regional default and the
            role of account attribution and fraud screening be explained before checkout?</li>
        </ul>
      </section>
      <section>
        <h2>How we tested</h2>
        <p>We used headless desktop Chromium {controls.file.chromium} in English, signed out and without a blocker.
          Each condition used a fresh browser context. Pages within a profile shared its cookies.
          We waited six seconds after the document became ready, separated the first field change from Save,
          checked the saved state, waited again after confirmation, scrolled in four steps and observed for six more seconds.</p>
        <p>We recorded selected browser requests and responses from the page, frames and service workers.
          Worker timings use the browser’s request clock and an approximate alignment to the page clock.
          The test began at the English page URLs in the plans. It covers neither Firefox browser telemetry nor traffic
          inside a VPN tunnel. It covers no mobile, signed-in or additional regional experience.</p>
        <p>All 90 planned visits completed without a flagged capture gap. The recorder recognizes selected
          request formats and cookie names. A zero means no match in these windows. It cannot rule out unrecognized
          requests, background traffic outside a window, server-side processing or later changes.</p>
      </section>
      <Downloads studies={studies} base={base} />
      <Explorer studies={studies.map(r=>({id:r.id,title:r.title,file:r.file,pages:r.pages,digest:r.files[0].sha256}))} />
    </article>
  </SiteChrome>;
}

import Link from "next/link";
import { CLAIM_BOUNDARY, claimBoundaryParagraph } from "@/lib/claim-boundary";
import { committedDetectorCalibrationReadiness } from "@/lib/detector-calibration-source";
import {
  MEASUREMENT_CALIBRATION_MAXIMUM_WORST_CASE_HALF_WIDTH,
  MEASUREMENT_CALIBRATION_MINIMUM_CLASS_DENOMINATOR
} from "@/lib/measurement-candidate-binding";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sitePagesBasePath } from "@/lib/site-url";
import { SiteChrome } from "../_components/site-chrome";
import "@/app/_design/reading-imports";
import "./methodology.css";
import { ValidationResults } from "./validation-results";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  title: "Methodology",
  description:
    "How to read a Site Behavior Lab scan. See what the browser records, how to interpret a zero, and when two visits can be compared.",
  path: "/methodology/"
});

// A dated example should keep pointing at the same evidence after the next corpus refresh.
const NPR_REPORT = "https://github.com/iAnonymous3000/site-behavior-lab/blob/1c0daa61412879e51be6115d91666ae239d5ac1d/public/v3/reports/20261212-a60e386b8954e42e707a29472e6c6c7d.json";

export default function MethodologyPage() {
  // Recompute eligibility from the committed studies and release identity on each build.
  const calibration = committedDetectorCalibrationReadiness();
  return (
    <SiteChrome activePath="/methodology/" shellClassName="da">
      <div className="legal-page methodology">
        <header className="legal-header" id="guide">
          <p className="eyebrow">Methodology</p>
          <h1>How to read a scan</h1>
          <p className="method-lead">
            A scan shows what happened when an automated browser visited one page. We record one visit
            for each setting you choose. Another visit can give a different result.
          </p>
          <p>
            We open the page in Chromium with fresh cookies and storage. We record requests, cookie names,
            storage keys and selected script activity. The homepage scanner observes consent banners
            without clicking. It can scroll and, if you choose the typing test, enter a made-up value.
            A page can send that value before anyone submits a form.
          </p>
        </header>

        <figure className="method-example">
          <figcaption>
            <strong>NPR · HTTP requests</strong>
            <a href={NPR_REPORT}>December 12, 2026 report</a>
          </figcaption>
          <div className="method-counts">
            <div><strong>543</strong> <span>Global Privacy Control off</span></div>
            <div><strong>533</strong> <span>Global Privacy Control on</span></div>
          </div>
          <p>
            The browser made ten fewer requests with the signal on. We cannot tell from two visits whether the privacy signal
            caused the difference.
          </p>
          <p className="method-note">
            This scan recorded the settings. It did not check the signal in the page’s JavaScript.
            We excluded a third visit because the browser may have missed requests from a background worker.{" "}
            <a href="#repeatability">See what varied when we kept settings the same.</a>
          </p>
        </figure>

        <section className="legal-section method-guide" id="coverage">
          <h2>What does a zero mean?</h2>
          <dl>
            <dt>Complete</dt>
            <dd>We saw no matches within the limits of that check.</dd>
            <dt>Partial</dt>
            <dd>We may have missed activity. You can still inspect what we recorded.</dd>
            <dt>Skipped</dt>
            <dd>The test did not run. For example, the page had no eligible field for the typing test.</dd>
            <dt>Unavailable</dt>
            <dd>We could not get usable evidence for this check.</dd>
          </dl>
        </section>

        <section className="legal-section method-guide" id="details">
          <h2>About the evidence</h2>
          <p>
            A detector flags a pattern. A script can check fonts to lay out a page, for example.
            We cannot tell its purpose from that check alone.{" "}
            {calibration.calibrationRateClaimsAvailable
              ? <a href="#detector-calibration">Check which detectors have published accuracy rates.</a>
              : "We have no published accuracy rates for these detectors."}{" "}
            <a href="#validation">See validation and reliability results.</a>
          </p>
          <details>
            <summary>What happens during a visit?</summary>
            <p>
              The scanner runs an automated browser without a visible window. Hosted visits can scroll
              and look for a linked privacy policy. Typing is off until you select it. A visit with typing off
              cannot tell you what the page would send in response to typing.
            </p>
            <p>
              The scanner does not log in or deliberately submit forms. It looks for the made-up value in selected
              outgoing traffic. It can miss data sent later, transformed or sent through a channel it cannot inspect.
            </p>
            <p>
              Each visit has a 45-second limit. A scan can take longer. If the shared browser disconnects,
              the scanner may repeat the visits once. The report uses one attempt.{" "}
              <a href="#v3-visit">Visit timing and limits</a>
            </p>
          </details>
          <details>
            <summary>What changes in a comparison?</summary>
            <ul>
              <li>
                <strong>Global Privacy Control</strong> asks sites to limit selling or sharing personal data.
                Request counts alone cannot show whether a site honored the signal.
              </li>
              <li>
                <strong>Consent</strong> comparisons appear in older reports and controlled studies.
                Their totals include requests before the choice. A click alone cannot establish which
                preference the site saved. Homepage scans only observe the banner.
              </li>
              <li>
                <strong>Filtering</strong> uses a snapshot of Brave’s network rules in Chromium. A rule match,
                a blocked request and a change in total requests measure three different things. A full Brave
                session can behave differently.
              </li>
            </ul>
            <p>
              Visits can run at the same time. Each has separate cookies and storage. Page content and the time
              spent on each visit can vary. <a href="#v3-comparisons">Comparison rules</a>
            </p>
          </details>
          <details>
            <summary>Which conclusions need more evidence?</summary>
            <p>
              The browser can record a request to a domain. It cannot see what happens behind that server.
              A familiar request format can suggest a service. A policy passage tells you
              what the text says. Neither proves what the recipient did.
            </p>
            <p>
              Mobile mode changes the screen size and enables touch input. A regional profile changes language
              and time settings. Check the recorded network location separately.{" "}
              <Link href="/catalog/" prefetch={false}>Detector evidence</Link> · <a href="#v3-recorded">Capture limits</a>
            </p>
          </details>
          <details>
            <summary>Who can see my report?</summary>
            <p>
              Anyone with the link can open an unlisted scan report until it expires after seven days.
              We remove query strings, cookie values and form contents, but the site and parts of the path
              can remain visible. Published examples follow a separate retention policy.{" "}
              <Link href="/privacy/" prefetch={false}>Privacy and retention</Link>
            </p>
          </details>
          <nav className="method-links" aria-label="Methodology reference">
            <a href="#technical-reference">Full technical reference</a>
            <a href="#historical-scanner">Reading older reports</a>
            <Link href="/glossary/" prefetch={false}>Glossary</Link>
          </nav>
        </section>
        <TechnicalReference calibration={calibration} />
      </div>
    </SiteChrome>
  );
}

function TechnicalReference({ calibration }: { calibration: ReturnType<typeof committedDetectorCalibrationReadiness> }) {
  // All cited fragments share one server-rendered reference. Targeting a section
  // reveals it directly, without depending on hydration or scripted disclosures.
  return (
    <div className="method-reference" id="technical-reference">
      <section className="legal-section">
        <p className="eyebrow">Methodology</p>
        <h2>Technical reference</h2>
        <nav className="method-links" aria-label="Technical reference sections">
          <a href="#validation">Validation and reliability</a>
          <a href="#repeatability">Repeat visits</a>
          <a href="#v3-visit">Live scanner</a>
          <a href="#v3-recorded">Recorded evidence</a>
          <a href="#local-investigations">Investigations</a>
          <a href="#v3-comparisons">Comparisons</a>
          <a href="#v3-shields">Filtering</a>
          <a href="#v3-retention">Retention</a>
          <a href="#historical-scanner">Historical scanner</a>
          <a href="#corpus">Corpus</a>
          <a href="#trust-boundaries">Verification</a>
          <a href="#detector-calibration">Detector accuracy</a>
          <a href="#schema-errata">Schema errata</a>
        </nav>
        <p>
          The homepage form and <code>POST /api/v3/scan</code> use the v3 scanner. The resulting{" "}
          <code>ScanReportV3</code> is available at <code>/v3/reports/&lt;id&gt;</code>. Reports under{" "}
          <code>/reports/</code> use the earlier v1 or v2 scanner. Its retired endpoint{" "}
          <code>POST /api/scan</code> returns <code>410 Gone</code>. Check the schema on the report before
          comparing it to a different generation.
        </p>
        <p>
          <strong>Reading reports from scanner version 3.5.</strong> A recorded consent click can mean the
          scanner tried a control without confirming that the page received the click. The scanner could
          mark a scroll complete even if it timed out or the page never moved. Check these limits before
          comparing visits.
        </p>
        <p>
          A local PageGraph import is the disclosed exception: it adapts a paired GraphML capture and metadata
          sidecar produced outside this service. That path records request evidence from a self-reported
          Brave Nightly crawl; cookie, storage, fingerprinting, detector, and consent evidence are explicitly marked
          unsupported rather than shown as observed zeroes. The GraphML binds its schema, root URL, capture date, and
          duration, while browser, environment, tool, sanitizer, and quality declarations come from the sidecar and
          are not cryptographically attested.
        </p>
      </section>

      <ValidationResults />

      <section className="legal-section" id="v3-visit">
        <h2>The live scanner: what a v3 visit does</h2>
        <p>
          The v3 scanner loads the page in headless Chromium, in a browser context created for that visit alone, so
          no cookie or stored value carries over from another visit. A desktop visit uses a viewport of 1366 by 860.
          A mobile visit uses 390 by 844 with touch input; it does not set a mobile user agent string, so a site that
          picks its mobile page from the user agent can still serve its desktop page. The default locale is en-US and
          the default timezone is America/New_York. A scan that asks for a regional profile uses that profile&apos;s
          locale and timezone instead: de-DE and Europe/Berlin for the European Union profile, ja-JP and Asia/Tokyo
          for the Asia-Pacific profile. A profile changes what the browser reports about itself, not where the visit
          comes from. Only a visit dispatched to a regional worker records that worker&apos;s region as its egress;
          any other visit records the label its deployment set, or <code>local</code>.
        </p>
        <p>
          The scanner does not disguise itself. It does not change its user agent, solve challenges, or hide that
          the browser is automated, because a report gathered under a disguised identity would misdescribe its own
          conditions. When the scanner recognizes a challenge or bot-wall page, it reports the visit as one and
          skips the rest of it. A refusal it does not recognize can appear as an HTTP error or as an ordinary page.
          All of the visit&apos;s traffic goes through a proxy that resolves each
          host when it connects and refuses private and loopback addresses. Non-proxied WebRTC UDP is turned off in
          the scanner&apos;s browser. The scanner can record a WebRTC API call. A TCP relay can still
          use the proxy, and the report does not list the relay hosts or inspect the tunnel contents.
        </p>
        <p>
          A visit runs up to five phases in a fixed order and has a deadline of 45 seconds. The report records when
          each phase started and ended and whether it completed, was partial, was skipped, or failed.
        </p>
        <ol>
          <li>
            <strong>Load.</strong> The scanner navigates to the address and waits up to 20 seconds for the document
            to be parsed. It then waits up to 2.2 seconds for the network to go quiet and a further 1.5 seconds. It
            checks the title and visible text for signs of an error, a consent wall or a challenge.
            If the only response is an HTTP 200 document of up to 2,048 encoded bytes, the scanner
            withholds a page verdict when the text is empty or a placeholder, or the response sends cookie
            headers. Even a readable message can be an intermediate step. This can also exclude a working
            small page. A load that does not finish is reported as a timeout or a navigation error.
            Only a visit classified as a page proceeds to the later phases.
          </li>
          <li>
            <strong>Consent banner.</strong> The scanner looks for a cookie banner in the page, in up to eight of
            its frames, and in the open shadow roots consent platforms use. It tries the controls of known consent
            platforms first, then a conservative match on whole button labels inside a container that mentions
            cookies, consent, or privacy. A homepage scan records the platform and whether the
            first layer offers accept, reject, and a settings entry. It clicks nothing.
            The following details explain prior reports and controlled studies. An accept-all visit looks
            for an accept control on the first layer. A reject-all visit looks for a reject control there and may
            open settings to find one. It checks the label, visibility and availability of the control.
            From <code>sbl-v3.20.0</code>, a visible first-layer choice in the page or a checked
            frame takes priority over a separate cookie settings link.
            From <code>sbl-v3.21.0</code>, a cookie link beside unrelated buttons cannot
            establish that they are consent choices. If the scanner reaches its control
            search limit before it can finish, it marks the check partial.
            The scanner records a click only when it observes a click event on that control.
            After a click the scanner waits 1.2 seconds. A click can still leave the preference unchanged.
          </li>
          <li>
            <strong>Scroll.</strong> Unless this step is off, the scanner requests scrolls to 35%, 70%, and 100%
            of the initial document height, pausing 200 milliseconds at each step, and then waits three seconds.
            The wait was two seconds from <code>sbl-v3.34.0</code> through <code>sbl-v3.36.0</code>
            and 1.2 seconds before that. The same wait applies to both
            conditions so extra requests cannot extend one side of a comparison. A visit can end
            while new requests are still starting.
            The targets stay fixed if the page grows. From <code>sbl-v3.6.0</code>, the original document must
            acknowledge all three commands and a final check within five seconds.
            <p>
              A page can acknowledge a command without moving. The scanner checks the position with Chromium
              before the commands and after the wait. The viewport height must match. A long page must move down
              to at least its original bottom. A page that fit at the start must still fit. A timeout, error or
              unverified final position leaves the scroll partial and rules out a comparison. Even a completed
              scroll cannot show that every section was visible or that all delayed content loaded.
            </p>
          </li>
          <li>
            <strong>Typing test.</strong> When enabled, the scanner tries a random synthetic value in visible
            text, email, telephone, URL, or multi-line fields across the page, its frames, and open shadow roots.
            From <code>sbl-v3.22.0</code>, it attempts at most six fields per visit, including failed entries.
            Each frame gets only the remaining attempts. In each document it checks up to 1,500 field candidates
            and up to 1,500 elements for open shadow roots. If a limit cuts discovery short, the test is partial
            even when a field accepted the value. Earlier reports did not record these discovery limits.
            A measured zero requires a completed initial load with HTTP 200, a nonempty request log,
            successful cache setup and a completed check on at least one field.
            The scanner focuses the field, sets a value by script and dispatches input, keyup and change events.
            It can miss handlers that require keydown, keypress or trusted browser input. The count excludes
            matching request addresses for Google suggestions, ArcGIS, Nominatim, Bing suggestions and Algolia
            indexes. From <code>sbl-v3.33.0</code> those matches are disclosed separately and limit coverage.
            An email field receives an address at <code>example.invalid</code>. It skips password fields and
            excludes likely search and suggestion controls using labels, roles and other hints. These rules can
            miss a search field or exclude a relevant one. The scanner does not submit the form. From <code>sbl-v3.19.0</code>, the scanner checks for disabled
            fieldsets, inert containers and fully transparent fields or frames before entering a value.
            From <code>sbl-v3.21.0</code>, the scanner checks multi-line fields and names such
            as <code>search_query</code> for search hints. Both consent and typing checks include
            inline frames created with <code>srcdoc</code>, <code>about:blank</code> or an HTTP(S) blob URL. If the scanner cannot verify the
            inherited origin, it skips interaction in that frame and marks the check partial.
            When it attempts to enter a value, the scanner then waits 1.2
            seconds. From <code>sbl-v3.7.0</code>, the request log, beacons, WebSocket messages and typing
            findings share one cutoff. Traffic that arrives later, while the scanner checks tracking aliases,
            falls outside the visit.
          </li>
          <li>
            <strong>Policy check.</strong> On the lead visit only, and unless the scan turned this step off, the
            scanner looks for a privacy-policy link among the links of the page and its frames, opens that address
            in a separate page of the same browser context with a 10-second navigation limit, and reads up to
            250,000 characters. From <code>sbl-v3.31.0</code>, it allows up to four more seconds to check
            that the address and text stay the same for 750 milliseconds, or 1.5 seconds for text under
            3,000 characters. From <code>sbl-v3.32.0</code>, a short read must also reach the last
            of 13 sampling intervals. A proxy refusal can leave that check unavailable.
            A script can still change the page later.
            The request log, cookies, and storage are read before the policy page opens, so the policy
            page&apos;s own traffic is in none of them.
          </li>
        </ol>
        <p>
          A visit ends when its phases finish or at the deadline, whichever comes first. A visit that reaches the
          deadline is reported as timed out, and every evidence family it had reported as complete is marked
          partial. The visit does not hover, log in, submit a form, or click anything other than the consent
          controls above, and it does not navigate away to provoke unload beacons, so a transmission a page sends
          only at teardown is not measured. Sites can behave differently for real users, regions, accounts, or
          network locations. If the shared browser disconnects mid-scan, the scanner can repeat the
          visits once within the scan deadline. The site may receive more visits than the report shows.
        </p>
      </section>

      <section className="legal-section" id="v3-recorded">
        <h2>What a v3 report records</h2>
        <p>
          Each evidence family carries its own coverage status: complete, partial, unavailable, or skipped, with a
          reason. An empty table in a family that is not complete is not an observed zero.
          The <a href={`${sitePagesBasePath()}/schemas/scan-report.v3.schema.json`}>v3 JSON Schema</a> describes the structure
          of current downloads. Verification also checks the evidence behind comparisons and reapplies redaction.
        </p>
        <ul>
          <li>
            <strong>Requests.</strong> Up to 1,500 requests per visit: the address with its query string and
            fragment removed, domain, method, resource type, status, protocol, size, timing, first or third party,
            and the phase in which the request was made. Paths can contain sensitive text. From sbl-v3.33.0,
            the scanner also masks recognized encoded addresses containing credentials, a query or a fragment
            inside a path, cookie name or storage key. Check older files before sharing.
            A redirected request is one row with its chain of earlier addresses. From
            <code> sbl-v3.38.0</code>, earlier steps can show their own method, redirect status
            and cache indication. Older records leave those methods, statuses and bodies unknown.
            The final response belongs only to the final address. HTTP totals exclude WebSocket traffic.
            Starting with scanner sbl-v3.4.0,
            third-party totals include earlier third-party
            contacts in that chain, even when the final address is first-party. The request counts once.
            A request can count even if Chromium recorded no response from the final server.
            In those cases the report cannot confirm delivery. Chromium can also report that an attempt failed
            before connecting. The log omits those attempts. Since sbl-v3.33.0, the report gives their count
            separately without retaining the failed addresses. Isolated frames, worklets and new windows can
            run outside the measured page. The scanner marks possible gaps and tries to close new windows.
            Older reports keep their recorded totals. When counting rules may differ, site history uses
            the same rule for both visits if both have the underlying request records.
            Each row keeps a fixed allowlist of request and response header facts and the initiator
            Chromium reported, with up to ten script frames. A shortened stack may omit the starting script.
          </li>
          <li>
            <strong>Workers.</strong> The scanner records requests from dedicated workers. Service Workers are allowed
            to run, and the report lists each registration&apos;s scope, script address and state.
            From <code>sbl-v3.16.0</code>, the scanner checks that it saw each service worker load its script
            and that its request log agrees with the browser&apos;s. If those checks fail, request coverage
            stays partial. From <code>sbl-v3.31.0</code>, the scanner checks the requesting document
            against observed registration scopes. A response marked as handled by a service worker can
            remain unattributed when the scope is missing or more than one worker could match.
            From <code>sbl-v3.32.0</code>, an active version remains eligible while an update
            to the same script waits. Earlier counts could miss those responses.
            The scanner starts watching shared workers after they appear, so it can miss
            early traffic. Shared workers always make request and WebSocket coverage partial.
            Fingerprinting coverage is assessed separately.
          </li>
          <li>
            <strong>Pending requests.</strong> A service worker can answer a page request without
            contacting the server. From <code>sbl-v3.17.0</code>, the scanner checks which document
            asked for a resource and when its service workers started. If no worker could have
            handled the request, the report can show it with delivery unconfirmed. If local handling
            is still possible, the scanner withholds the uncertain destination and marks request
            coverage partial. Earlier servers that returned redirects still count.
          </li>
          <li>
            <strong>Proxy limits.</strong>{" "}
            A shared proxy failure can also make several visits partial. Its impact on a single visit is
            unknown. Earlier reports can overstate per-visit loss counts.
          </li>
          <li>
            <strong>WebSockets.</strong> Up to 64 WebSocket attempts per visit. A handshake or frame traffic can confirm a connection.
            The report lists the address and how many frames
            and bytes went each way. The typing test checks up to 200 outgoing frames during the typing phase and
            up to 200 more across all other phases combined. Earlier traffic cannot use up the typing phase’s
            allowance. From <code>sbl-v3.15.0</code>, the typing test also checks the address used
            to open each connection. Reports omit the query string and frame contents.
          </li>
          <li>
            <strong>Cookies.</strong> Up to 500 cookies per visit, read from the browser after several phases and
            once more before the policy check. The report records names, domains, paths, flags, lifetimes,
            partition keys and the first phase in which each cookie appeared. A short lifetime can round
            to zero days even when the cookie has an explicit expiry. An HTTP source is known only for
            HttpOnly cookies. A script can try to write a cookie without changing it. The same name can also
            occur on several domains, paths or partitions, so a name match cannot identify the setter.
            From <code>sbl-v3.9.0</code>, each visit reads its own cookie jar and tracks the first
            observation separately for each partition. Earlier reports can omit a partition key
            or show a cookie in an earlier phase than when it appeared.
            From <code>sbl-v3.28.0</code>, a cookie can point to a direct response with a matching name
            and host, a JavaScript write attempt, or the first phase where a value changed between samples.
            A response can also record an explicit rejection count. Missing observations cannot establish
            that no write was attempted. Reports omit cookie values and their comparison hashes.
          </li>
          <li>
            <strong>Storage.</strong> Up to 1,000 storage records per visit. Each frame check reads up to 200 local
            and 200 session storage keys with the UTF-8 byte size of each measured value.
            For up to 50 IndexedDB databases and 50 Cache Storage caches per partition, we record names only and leave size unmeasured.
            An individual limit can make coverage partial even below the visit total.
            The scanner reads the default storage bucket at the end of the visit.
            From <code>sbl-v3.23.0</code>, the hosted browser uses Chromium’s storage partitioning.
            We check each accessible frame’s storage key and mark gaps in coverage if a partition cannot
            be inspected. Identical names in different partitions count separately. The phase records when
            the scanner first saw a name. It gives no creation time.
            Earlier samples cover up to 12 frames, so a key in another frame may first appear at the final read. A zero
            recorded for a name before <code>sbl-v3.6.0</code> does not mean the database or cache was empty.
            Older local and session storage sizes counted UTF-16 code units. Reports omit stored values
            and database contents.
          </li>
          <li>
            <strong>Reviewing a visit.</strong> <Link href="/investigate/" prefetch={false}>Investigate</Link> keeps
            repeated request rows separate. It shows recorded initiators, redirect hops and selected header facts.
            Chronological order alone cannot establish causation. A local recording can also show script activity
            under an address that matched one recorded script response. Profiling can change timing and covers
            only the page target. Code can supply its own address.
          </li>
          <li>
            <strong>Service labels.</strong> A request, cookie, or storage record whose host matches the{" "}
            <Link href="/catalog/" prefetch={false}>v3 catalog</Link> gets the most specific matching service and category.
            The organization and region are estimates. A filter-list match with no catalog entry keeps a
            domain label. Third-party counts follow registrable domain boundaries, so an asset host can count
            even if it shares an owner with the site. A catalog match alone cannot establish tracking intent.
            Archived visits use the catalog digest recorded at capture when that version is available.{" "}
            <a href="https://github.com/iAnonymous3000/site-behavior-lab/blob/main/docs/v3-service-labels.md#checking-a-domain-group" rel="noreferrer">
              Reproduce four domain counts from the recorded requests
            </a>.
          </li>
          <li>
            <strong>Analytics and advertising beacons.</strong> Requests in recognized protocols, including GA4,
            Google Ads, Meta, TikTok, X, Adobe, LinkedIn, Snap, Pinterest, Microsoft UET, Reddit, Segment,
            Amplitude, Mixpanel, PostHog, Microsoft Clarity, and Cloudflare Zaraz, are identified. Eight of them (GA4,
            Meta, TikTok, Adobe, Segment, Amplitude, PostHog, and Cloudflare Zaraz) are recognized by the shape of
            the request, so they are also decoded when sent to a first-party host. For those requests, a
            pattern match cannot establish which software ran on the server or whether it forwarded any data.
            The other nine are recognized only at their own service&apos;s hosts.
            The scanner recognizes Clarity collection requests but cannot read their opaque payloads.
            From <code>sbl-v3.31.0</code>, it also checks supported fields in nested Zaraz data.
            Older Zaraz readings and Clarity messages have incomplete coverage. An older Zaraz
            POST can leave a gap even when no event was decoded.
            The report keeps standard event names, generalizes custom ones,
            and records whether an identifier field such as email or phone carried a value. It never stores the
            value. A label such as Purchase does not verify a purchase or a successful delivery.
            From <code>sbl-v3.38.0</code>, a group can point to one request with a recorded 2xx response.
            Other events in the group may have arrived in different requests. A missing body can leave
            field coverage incomplete even when a response is visible. A unique outgoing zero length with
            a matching response can establish an empty POST.
            From <code>sbl-v3.33.0</code>, a bare pixel request no longer supplies a default
            page view, conversion tracking or remarketing event. The display withholds
            ambiguous older labels. The recorded JSON keeps the original names.
            From <code>sbl-v3.11.0</code>, the scanner reads Mixpanel form fields in any order.
            If a recognized message could not be decoded, the scanner can still report contact
            fields it found, but it cannot rule out others or establish that a field is new.
            From <code>sbl-v3.12.0</code>, a list of blank or missing values does not count as
            contact data. The scanner also checks populated identifiers in Adobe identity maps
            and contact fields in Mixpanel and PostHog profile updates.
            From <code>sbl-v3.13.0</code>, the scanner checks Amplitude profile updates and
            recognizes Segment name and street address fields. On other sites, a TikTok Pixel
            match requires both a supported endpoint and evidence of a pixel event.
            From <code>sbl-v3.14.0</code>, the scanner reads contact fields in multipart
            Meta Pixel forms and excludes parameters inside links in those forms.
            From <code>sbl-v3.15.0</code>, the scanner distinguishes Google Ads script downloads
            from conversion requests. It checks Adobe Edge collection messages and excludes
            the browser&apos;s permission checks from Adobe event counts.
            From <code>sbl-v3.18.0</code>, these checks stay in the request log and are excluded
            from all analytics counts. The scanner checks collection paths more closely and
            ignores empty Amplitude, Segment, Mixpanel and PostHog batches.
            From <code>sbl-v3.19.0</code>, it checks GA4 event parameters and user properties for
            populated contact fields. It also recognizes Google Ads remarketing and user list requests.
            These requests cannot establish a conversion or membership in an audience.
            From <code>sbl-v3.21.0</code>, the scanner checks URL-encoded form fields for
            Google Ads, X, LinkedIn, Snap, Pinterest, Bing and Reddit. When it cannot read the
            body, it keeps evidence from the URL and marks the result partial.
          </li>
          <li>
            <strong>Tracking aliases (CNAME cloaking).</strong> The scanner checks first-party subdomains, including those
            that redirected the request, for aliases to known trackers. It checks at most 24 hosts
            per visit, starting with the most HTTP requests. Hosts seen only over WebSockets
            come last. The check is partial if any candidates remain unchecked.
            If a request carries the typing
            test value to a subdomain whose alias check could not finish, the typing result is partial.
            From <code>sbl-v3.11.0</code>, the scanner also checks subdomains seen only in
            WebSocket traffic. A socket that exchanged messages adds no HTTP requests to the count.
          </li>
          <li>
            <strong>Fingerprinting API use.</strong> Calls to canvas readback and canvas font measurement, WebGL,
            audio, WebGPU, high-entropy client hints, DOM font enumeration, page-wide DOM observation of the kind
            session-replay scripts use, WebRTC, and attempted script writes to{" "}
            <code>document.cookie</code>, with the realm that made the call and the domain of the calling script
            when the event log supports attribution. Canvas font detection needs at least eight
            measurements with four distinct font settings and a text sample. A script domain is named
            only when the log shows 20 distinct settings for that domain. The separate{" "}
            <code>document.fonts.check</code> rule looks for at least ten distinct primary font
            families checked by a single script in one context. Changing only the font size does not add a
            family. A match cannot establish the purpose of the calls.
            From <code>sbl-v3.33.0</code>, canvas text must precede a qualifying read. The WebGL rule needs
            a returned unmasked renderer or vendor string and a call to <code>readPixels</code> for at least
            16 by 16 pixels in the same context. A canvas export alone does not qualify. The audio rule
            requires another observed audio node on the same successfully rendered offline graph.
            A single WebGPU adapter request and client hints are informational. Cookie setter calls are recorded separately. Other detected kinds
            count toward the fingerprinting gate. From <code>sbl-v3.23.0</code>, the highlights and SARIF
            warnings use that same rule. Earlier published JSON keeps its original highlight criteria.
            Each document or worker can retain 600 events in its auxiliary log. From <code>sbl-v3.25.0</code>,
            when the log is full, less frequent APIs can take slots from the busiest API. Earlier versions
            kept only the first 600 events. From <code>sbl-v3.26.0</code>, a separate record keeps the
            first ten distinct primary families per script, up to 600 script and family pairs, and the
            first request for each high-entropy hint. The scanner can check the caller of up to 6,000
            additional font calls outside the log. It counts each observation once. Any loss from the log
            makes coverage partial. A signal can still be present while its total count remains unknown.
            The report distinguishes matching canvases from recorded method calls. WebGL, audio and WebRTC
            use a separate observer that does not report script domains.
          </li>
          <li>
            <strong>Client Hints.</strong> From <code>sbl-v3.27.0</code>, a call counts once if it requests
            at least one recognized high-entropy hint. Only those calls contribute script domains and realms.
            A request does not tell us which values the browser returned. Earlier reports grouped all
            Client Hints calls, so they cannot reliably identify which scripts requested high-entropy hints.
          </li>
          <li>
            <strong>Typing test.</strong> How many fields accepted the value, how many were in frames or shadow
            roots, and each third-party or aliased destination whose outgoing request carried the value.
            From <code>sbl-v3.22.0</code>, the discovery record also describes known gaps, search exclusions
            and any restriction to fields marked for a named test. The scanner skips possible location
            lookups, including some checkout fields labeled city, ZIP or postal code. A missing label
            reference limits coverage. From <code>sbl-v3.25.0</code>, the scanner skips that field and
            continues looking in open shadow roots within the same limits. A result of zero covers only the fields and
            channels exercised during this visit. A skipped test gives no count. The
            scanner looks for the value in request addresses, in request bodies of up to 64,000 bytes (when
            compressed, decompressed up to 1 MiB and searched up to 128,000 characters), and in outgoing
            WebSocket frames within the limits above. Request body inspection has a 12 MiB budget per visit.
            From <code>sbl-v3.38.0</code>, that includes unsuccessful follow-up reads. The scanner
            can check for a literal test value in plain text uploads up to 512 KiB when Chromium
            omits the body during typing and confirms its type and size. Version 3.37 checked up to
            256 KiB. The scanner discards the text. Other encodings can still
            escape detection, so the report marks inspection as partial.
            From <code>sbl-v3.33.0</code>, the typing test allows 16,384 individual field checks
            across eligible messages. It can skip groups with no possible match. A field left
            unchecked at the limit makes coverage partial. Confirmed matches remain visible.
            Chromium can omit a longer body. From <code>sbl-v3.6.0</code>, a known inspection gap in an
            eligible outgoing message during typing marks the test partial. A match in another message
            remains visible. From <code>sbl-v3.31.0</code>, a plain HTTP request carrying
            a test value needs a recorded response to count. Without one, the scanner cannot distinguish
            a proxy refusal from a server that received the request and closed without replying.
            An unambiguous response can count even when cross-origin rules prevent the page from reading it.
            The reader also withholds ambiguous matches in earlier reports.
            From <code>sbl-v3.10.0</code>, incomplete coverage includes an outgoing message on a
            WebSocket beyond the connection limit, a Base64 message the scanner cannot confirm is
            complete at the inspection limit, and an unreadable body sent to a possible tracking
            alias whose DNS lookup did not finish successfully. Earlier reports could show a
            complete typing test in these cases.
            From <code>sbl-v3.12.0</code>, the scanner checks individual query and form values
            for Base64 messages containing the test value. From <code>sbl-v3.13.0</code>,
            this includes strings in JSON and text fields in multipart forms. The same capture limits apply.
            From <code>sbl-v3.14.0</code>, the scanner also recognizes a SHA-256 digest
            sent as a complete Base64 or URL-safe Base64 value in JSON or form data.
            If a server refuses the browser&apos;s permission check (CORS preflight), the scanner
            still checks the URL of that request but excludes the body the browser never sent. If Chromium
            reports a request containing the test value and the scanner cannot confirm that it went out, the
            typing result is partial. From <code>sbl-v3.19.0</code>, when a field sends a test value and
            immediately clears it, the report keeps the observed transmission. The field does not count
            as having retained the value, and the partial test cannot support a comparison.
            From <code>sbl-v3.20.0</code>, the scanner also checks gzip-compressed data inside binary
            WebSocket messages. Damaged gzip data makes the typing test partial.
            The test checks plain, URL-encoded, hexadecimal, Base64, MD5, SHA-1, and SHA-256 forms.
            Each HTTP request, WebSocket opening URL or outgoing frame counts once, even when it
            contains several forms of the test value. Sending the same value again counts as another transmission.
            The scanner ignores a transfer to the site of the frame where it entered the value, except when
            the recipient aliases to a tracker. If no field kept the value, check the coverage status to see
            whether the scanner found no eligible fields or could not finish the test.
          </li>
          <li>
            <strong>Consent.</strong> What the banner offered, what was clicked and on which layer, and what the
            page then exposed about the choice: the IAB TCF, GPP, and US Privacy APIs, Google Consent Mode signals
            carried by requests, and the known consent-platform cookies that belong to the scanned site and apply to
            the page. The scanner looks for agreement in applicable TCF readings, supported cookies or settled
            Google Consent Mode messages. A matching signal could already have been the default.
            Messages from embedded frames count too. They can reflect a different site’s choice.
            The totals include activity before the click. Public visits observe controls without selecting them.
            Detection is heuristic and covers a limited set of languages. The reader withholds
            For recordings before <code>sbl-v3.21.0</code>, a missing control may reflect a search
            limit. Before <code>sbl-v3.7.0</code>, a missing policy link could reflect a timeout.
            consent judgments that depend on earlier evidence it cannot reconstruct. This includes
            TCF readings before <code>sbl-v3.23.0</code>, mixed Google Consent Mode signals
            before <code>sbl-v3.29.0</code> and OneTrust and Cookiebot states before <code>sbl-v3.30.0</code>.
            From <code>sbl-v3.30.0</code>, a OneTrust reading needs an interaction count and a
            matching site&apos;s banner closure. Cookiebot needs a saved choice with explicit
            marketing and statistics settings. Cookie values stay out of the report.
          </li>
          <li>
            <strong>Privacy-policy cross-check.</strong> The scanner looks for short, direct statements
            about using no cookies, using no third-party cookies, neither selling nor sharing personal data,
            or honoring Global Privacy Control. A statement about sale alone cannot establish a position on
            sharing. The rules cover limited wording and languages. Ambiguity, qualifications and missing
            text can leave a topic unclassified. Read the linked policy for context. The scanner also checks
            whether the policy names services observed during the visit. A shared brand name alone does
            not identify a service. For example, mentioning Google Fonts does not count as naming Google
            Analytics. When the scanner reads the full text, it keeps all unmatched service names, even
            if the summary only lists a few. A redirect to a page the scanner cannot identify as a privacy
            policy leaves this check unavailable. A privacy directory, a topic archive or an address
            alone cannot identify the policy. The title or first visible, unlinked main heading must name it.
            For reports before <code>sbl-v3.32.0</code>, the reader withholds policy checks
            based on fewer than 3,000 characters because the page may still have been loading.
          </li>
          <li>
            <strong>Brave Shields evaluation.</strong> When the filter lists are available, the report
            records rule matches on HTTP requests under the Standard and Aggressive settings. Only a Shields
            visit applies those network rules. WebSocket connections are not evaluated or blocked.
          </li>
          <li>
            <strong>Conditions and provenance.</strong> The visit&apos;s device, Global Privacy Control, Shields,
            and consent settings and which optional steps were requested, with the phase list saying which ran; and
            the report&apos;s scanner version, build commit,
            Chromium, Playwright, and ad-block engine versions, filter-list and catalog digests, egress region,
            locale, and timezone.
          </li>
        </ul>
        <p>
          Older reports have additional limits. Before <code>sbl-v3.2.0</code> the reader withholds
          consent verification and typing results. Before <code>sbl-v3.1.0</code> it also withholds
          fingerprinting, the result of the consent click and consent mode signals read from
          beacons. Those rules have since changed and cannot be
          recomputed from stored evidence, so the report says the results are withheld instead of showing numbers
          produced under the old rules. What a v3 report still does not measure is listed, entry by entry, in the{" "}
          <Link href="/catalog/#coverage-boundary" prefetch={false}>published coverage boundary</Link>.
        </p>
      </section>

      <section className="legal-section" id="local-investigations">
        <h2>Investigating a choice across pages</h2>
        <p>
          <Link href="/investigate/live/" prefetch={false}>Investigate online</Link> makes a separate series
          of signed-out desktop visits. It checks the landing page for public links and can follow a notice,
          a website-specific notice, settings, an opt-out page and one related content page on the same origin.
          A recognized notice can lead to a same-origin HTTPS vendor list or cookie notice. External documents,
          unrecognized links and incomplete text leave gaps. A name can appear in an exclusion. An ordinary
          word can also be a product name. Check the matching term and the complete document before drawing a conclusion.
        </p>
        <p>
          Two rounds compare a baseline, Global Privacy Control and Do Not Track. The browser sends each
          simulated signal through a request header and a JavaScript property. Separate diagnostics can send
          just the header. The Lab checks both surfaces and reverses page and condition order in round two.
          Optional synthetic markers test whether URL information recurs in another request. A statement or
          request seen during discovery can direct one extra pair of fresh visits to a relevant signal.
          The study selects that pair before running the comparisons, if both visits fit. If no pair was selected,
          a disagreement or missing signal evidence in primary trials can trigger one observation-only pair
          after the plan finishes. Those observations stay separate from the original counts.
        </p>
        <p>
          The optional US start condition checks the managed scanner’s placement and its route to the Lab’s edge
          before a target visit. A second network check follows collection. A page can assign another region.
          Unstable or conflicting locations withhold comparisons. Comparing different scanner regions requires
          a US study and a second study within 24 hours under comparable conditions. Differences in time
          and site configuration can still affect the results.
        </p>
        <p>
          Repetition gives priority to a second fresh trial of a supported Preference change, separate
          telemetry opt-out and Global Privacy Control followed by refusal. Both modes allow up to 52
          scheduled visits and 12 minutes of browser work. Review coverage to see which diagnostics fit,
          which controls the browser recognized and which visits were incomplete. Without refusals the
          ceiling is 25 visits, or 27 with markers. The plan shows the limit before you authorize the test.
        </p>
        <p>
          With permission, a supported HTTPS page can receive a simulated negative choice. The browser can
          also activate a save control on a narrowly recognized cookie form. Other settings can remain at
          their defaults. The Lab requires a matching cookie change and a change in the interface, waits at
          least six seconds and scrolls. It checks the saved state again in a new document within the same
          profile. Unsupported controls and missing evidence leave that question open.
        </p>
        <p>
          The report separates the selected field, the save, confirmation, a later scroll and a return visit.
          A refusal can be visible on the return even if an earlier gap prevents a comparison.
          The report counts these observations and eligible comparisons separately.
          The timeline distinguishes stored identifiers from those present in request headers. Coverage is
          limited to supported channels and selected frames. A script call location can help explain a
          request. Signals in the same frame alone cannot identify the script that caused them.
          The investigator also samples the GPC property in up to 32 frames and workers. A context may
          disappear or change the property. The request view distinguishes these observations from
          recorded headers and links up to five caller steps within the same visit.
        </p>
        <p>
          For a statement about loading an ad tool, the report checks for a recognized script response
          in both orders. An event sent to an ad endpoint is separate evidence. Even a matching response
          cannot establish execution, a destination account or the purpose. A field name such as
          “diagnosis” can describe page content. The Lab discards its value. The page-address check
          compares selected fields with the exact public test address.
        </p>
        <p>
          A top-page observer watches the first assignment to <code>_ga</code> through the page cookie
          setter. It can identify a script running synchronously and check whether the cookie became
          visible. It can miss other frames, asynchronous callers or other write mechanisms. A
          <code> Set-Cookie</code> header can change or delete an existing cookie and can be rejected.
        </p>
        <p>
          The browser can read text already present inside supported collapsed disclosures without opening
          them. A matched sentence may have exceptions elsewhere. Version 9 checks for selected examples,
          audience limits and earlier wording across the document. Earlier quotes remain available for
          manual review. A second vendor list can leave a name search incomplete.
          For an eligible language redirect, it
          records the original and final paths and requires a fresh direct visit before testing a choice.
          No action trial can rely on a redirected page.
        </p>
        <p>
          Reopen the JSON at the investigation desk to check its digest and recalculate the findings.
          For a signed receipt, compare the signing key with an independent copy of the scanner’s public
          key. This checks who signed the evidence under that key. A signature cannot prove complete
          coverage, detector accuracy or what the site did with a request. A private case keeps local
          notes and a checkpoint separately from the signed evidence. Save the checkpoint independently
          to check the edition you received. You can <Link href="/investigate/verify/" prefetch={false}>try
          the evidence questions</Link> on dated public cases without starting a study.
        </p>
        <p>
          A zero third-party tracking count can coexist with analytics on a site’s own domain.
          <Link href="/investigate/" prefetch={false}> Investigate</Link> shows the separate counts and
          points to the underlying request groups. A host match alone cannot identify the specific
          payload or prove delivery. A browser snapshot cannot tell us whether the server retained it.
        </p>
        <p>
          A local journey can test a saved decision in a disposable profile. Each condition starts fresh.
          Settings trials check the confirmation and saved state, then compare the still-open page with
          a new document. Page order reverses on the second round. A match requires a recognized pattern
          and a 2xx response. Failed windows and dependent comparisons stay inconclusive.
        </p>
        <p>
          The <Link href="/investigate/mozilla/" prefetch={false}>Mozilla study</Link> shows how to inspect
          the timing, compare a cookie identifier with an event client ID and test signal headers separately
          from browser properties. A journey uses a different instrument from the hosted scanner.
        </p>
      </section>

      <section className="legal-section" id="v3-comparisons">
        <h2>Comparison visits in a v3 report</h2>
        <p>
          The homepage offers a single visit or a comparison using Global Privacy Control or
          simulated Brave Shields. The public API allows a lead visit and
          at most two comparison visits. Each changes one setting relative to the lead visit.
          Comparison visits skip the policy check.
        </p>
        <p>
          Visits run in groups of up to three at a time. Each visit has separate cookies and storage.
          They share DNS answers for the CNAME check and the address the scan&apos;s proxy resolved for each host.
          A site can see the same public IP address on multiple visits and may link them, limit traffic
          or return different content. Repeat the comparison at another
          time before attributing a difference to the setting you changed.
        </p>
        <p>
          The scanner tries to disable Chromium&apos;s HTTP cache in page and worker contexts on every visit
          to keep caching comparable with and without Shields. If that step fails, the report withholds the
          comparison.
        </p>
        <p>
          For Global Privacy Control (GPC), the scanner asks Chromium to send <code>Sec-GPC: 1</code>{" "}
          and sets <code>navigator.globalPrivacyControl</code> in the page and its frames. It does not
          install the property in workers. New GPC comparisons require evidence from the navigation
          header and a JavaScript check in the page. Each request shows the header only if observed.
          A reload or a new page during measurement prevents a comparison, even at the same URL.
          Earlier reports lack the page check. In older
          reports, a redirected request can also carry a header from an earlier hop.
        </p>
        <p>
          New comparisons require successful loads, the same recorded final origin and path, matching device,
          scroll and typing plans, a completed scroll when requested, and complete request evidence.
          We cannot compare query strings or fragments because the report omits them.
          For comparisons between saved reports, check the order, requested pages and final pages.
          A declared mapping or scenario is the author&apos;s assertion about the pages. Even a repeatable
          difference cannot establish its cause.
          A historical consent comparison also requires evidence that the requested control was activated and the
          observed consent signals agree with the choice. Reports before <code>sbl-v3.6.0</code> lack the
          activation check, so the reader withholds consent comparisons on those reports.
          From <code>sbl-v3.8.0</code>, when the scanner uses generic button labels, it only looks
          for a second choice in the original banner or a panel linked to its settings button.
          This can miss detached panels that lack a link. Older scans could mistake an unrelated
          button with the same label for a consent control.
          The visit window runs from the start of the page load through the typing phase. It excludes the
          separate policy read.
          Missing evidence can prevent a specific metric, such as the cookie difference, from being shown.
        </p>
        <p>
          When comparing two saved reports, the scanner checks the evidence for the requested settings in
          both lead visits. It withholds changes across scanner versions. To compare staging and production,
          target each environment directly and use the same final path.
        </p>
        <p>
          Even matching addresses can serve different content. Timing, experiments, rate limits or
          bot detection can change the results. One visit per condition cannot isolate the effect of a setting.
        </p>
      </section>

      <section className="legal-section" id="v3-shields">
        <h2>Brave Shields visits in a v3 report</h2>
        <p>
          A Shields visit uses Brave&apos;s open-source adblock-rust engine compiled to WebAssembly.
          Each report records the digest of the filter list snapshot used for the visit.
          A rule match describes a filtering decision. The scanner separately records a request it blocked.
          Blocking one script can prevent many later requests, so the change in total requests can differ
          from the number blocked. Some rules remove parameters from addresses. The scanner allows
          the main page navigation.
        </p>
        <p>
          From <code>sbl-v3.30.0</code>, the scanner checks a frame navigation against its parent
          document when available. In <code>sbl-v3.29.0</code>, the frame could appear to request
          itself, and a service worker could make a local replacement look like a remote response.
          Rerun the visit before relying on those counts. If a rule blocks a request, the
          scanner can supply an inert local replacement, such as a transparent image. A page
          can load that image without contacting the blocked server. Unsupported replacements
          leave the request blocked. The simulation skips iOS- and Android-specific sources.
          It retains the snapshot&apos;s default cookie-notice and mobile-app promotion network rules.
          DNS alias checks happen after observation and cannot prevent a request already sent.
        </p>
        <p>
          After a redirect, Chromium can follow the new address without giving the scanner another
          chance to block the request. A rule can match that address even when the request goes
          through. Only a recorded block counts as blocked.
        </p>
        <p>
          Aggressive mode applies blocking rules to eligible first-party and third-party requests.
          From sbl-v3.33.0, Chromium performs the server’s cross-origin permission checks during filtering.
          Earlier simulations could approve those checks locally, allowing a request the server would have refused.
          Standard mode applies a blocking rule only when the request is third-party, the matching rule comes from Brave&apos;s
          first-party list, or the rule itself targets first-party requests. A cookie-notice or app-promotion
          rule alone may therefore give a different result from native Standard mode on the same site.
          From <code>sbl-v3.33.0</code> overlapping first-party matches and regular expressions count.
          Event streams use XHR rules. The simulation applies network rules
          in Chromium and omits cosmetic filtering. Brave applies protections that no filter list
          expresses, so a blocked count describes this engine and list snapshot in this scanner. It does not
          establish what Brave would have done, or a lower bound on it.
        </p>
        <p>
          This simulation leaves social embed exception tags off, honors strict hostname rules
          (<code>strict1p</code> and <code>strict3p</code>) and reads both sides of filter-list
          conditional blocks. DNS alias checks require a catalogued tracking category or a filter
          that distinguishes the destination. A generic ping rule cannot establish the operator.
        </p>
      </section>

      <section className="legal-section" id="v3-retention">
        <h2>What a v3 report keeps, and for how long</h2>
        <p>
          A v3 report is redacted before it is stored or returned. Every address loses its credentials, query
          string, and fragment. Path segments, cookie names, and storage keys that look like an email address, a
          UUID, a token, or the typing-test value are replaced with a placeholder. Cookie values, storage values,
          request bodies, and identifier values are not in a report at all. Besides addresses, cookie names, and
          storage keys, a report keeps some short text that the page supplied, among it the label of a consent
          control the scanner matched, a quote of at most 220 characters for each policy claim it recognized, and
          the function names on a request&apos;s call stack. Addresses and email addresses inside the label and the
          quotes are redacted the same way. A report that still contains a query string, a fragment, or a typing-test
          value after redaction is refused instead of stored.
        </p>
        <p>
          A report from the scan form or the public API is unlisted: it is reachable only by its ID, which contains
          128 random bits. On the public scanner the link expires within seven days of the scan. Self-hosted
          scanners can shorten this period for new reports and refuse new saves when full. The report shows the
          link’s deadline. Reports in the public v3 corpus come from the
          seed workflow&apos;s scan runs (weekly, or started by a maintainer), are committed under{" "}
          <code>public/v3/</code> once a maintainer accepts a run, and do not expire on that clock.
          A refresh replaces the published examples. To verify an earlier one, use the report
          and manifest from the same commit in the{" "}
          <a href="https://github.com/iAnonymous3000/site-behavior-lab/commits/main/public/v3/manifest.json" rel="noreferrer">repository history</a>.
        </p>
      </section>

      <section className="legal-section" id="historical-scanner">
        <h2>The historical v1 and v2 scanner</h2>
        <p>
          Everything from here to the corpus section describes the scanner that produced the reports under{" "}
          <code>/reports/</code>. It no longer runs public scans. Its description is kept, in the present tense where
          it explains how to read those reports, because the reports are still published, still cited by the
          corrections ledger, and still the evidence behind the historical corpus statistics. Where it differs from
          a v3 visit, the v3 description above is the one that applies to a new scan.
        </p>
      </section>

      <section className="legal-section">
        <h2>The visit, in v1 and v2 reports</h2>
        <p>
          A v1 or v2 report contains one measured run per condition: one run for a single report and two for a
          comparison. The v1 and v2 scanner loaded the page in a headless Chromium browser with a fixed profile:
          en-US locale, UTC timezone, a desktop or mobile viewport, and a disclosed egress network. It did not
          scroll, click, or log in, with exactly two bounded exceptions described below. The visit ended after a
          capped duration, and later Node reports record the scan conditions (Playwright and browser versions,
          viewport, timezone, locale, GPC state, catalog version, egress) so a reader can identify the
          configuration. Historical reports that predate exact Playwright provenance show it as not recorded.
        </p>
        <p>
          A measured run is not a promise of exactly one network navigation. Consent verification may perform one
          disclosed post-choice reload, and policy analysis may open one separate, SSRF-guarded policy page after
          the primary request log is frozen. Reload- and policy-phase traffic is excluded from the main request
          counts. Requests observed while the document is alive during the typing test remain included.
          Teardown-only transmissions are not measured; a quiet typing test cannot establish their absence.
        </p>
        <p>
          A historical on-demand check after scrolling (retired alongside legacy <code>POST /api/scan</code>) ran as a
          separate visit that scrolled its page by script only once its own report was built, showing third-party hosts
          first contacted after scrolling began, call-stack hosts, GA4 and Adobe Analytics events, and same-visit
          Brave Shields list matches in its immediate result only (never saved, shared, exported, or printed).
        </p>
        <p>
          The scanner never disguises itself: it is an honest automated browser. Sites that block automation are
          reported as failed loads rather than being scanned through evasion, because a report gathered under a
          disguised identity would misdescribe its own conditions.
        </p>
        <p>
          Optional restart-safe execution used a fenced lease with at most two attempts. If scanner execution,
          publication, or status coordination was lost, the first attempt could be abandoned and the same admitted
          job retried once. The site could therefore receive an extra automated visit that was partial or that
          completed before its result was lost. A report is built from one completed attempt per condition and never combines
          requests or other evidence across attempts. If a complete report had already reached storage before status
          was lost, the scanner reconciled that exact report instead of visiting the site again.
        </p>
      </section>

      <section className="legal-section">
        <h2>What a v1 or v2 report records</h2>
        <p>The v1 and v2 scanner could record the following families; each report discloses any family it did not capture.</p>
        <ul>
          <li>Network requests (URL, domain, method, resource type, status), classified first/third party.</li>
          <li>Curated service labels from a hand-maintained, US-biased catalog of recognizable services.</li>
          <li>
            Cookies and local/session storage keys as privacy-filtered snapshots. Current reports also retain changes
            between visit-phase boundaries; those are snapshot differences, not direct observations of browser write
            events. Unreviewed names are hidden and values are omitted.
          </li>
          <li>
            High-entropy browser API calls and behavioral fingerprinting heuristics (canvas, WebGL, audio, WebRTC,
            listener coverage).
          </li>
          <li>Advertising-pixel events (Meta, TikTok, X) and whether their identifier fields carried values.</li>
          <li>DNS CNAME-uncloaking of first-party subdomains that alias to known trackers.</li>
          <li>A privacy-policy cross-check: the site&apos;s own policy text compared against the observed evidence.</li>
        </ul>
        <p>
          Advertising-pixel evidence distinguishes an observed endpoint, a retained event label, and a populated
          identifier field. A label such as Purchase does not verify a purchase or successful delivery. Current
          decoding reads multipart form bodies field by field and records unreadable, malformed, unsupported,
          and partially decoded bodies as coverage gaps while retaining supported observations. Older decoders
          did not record every such gap; missing labels or identifier fields in historical evidence cannot
          establish their absence from the original traffic.
          Optional evidence omitted from a legacy report remains unrecorded, even when its table is empty.
        </p>
        <p>
          Retained request and event counts describe activity within the measured visit; missing coverage can
          make them lower bounds. Cookie and storage snapshots can change in either direction, so incomplete
          snapshots are not lower bounds. Requests made by a dedicated Web Worker are recorded, but Service Workers are
          blocked before the page loads, so none runs; a SharedWorker&apos;s own traffic beyond the script that
          starts it is not recorded, and no WebSocket activity is recorded at all, neither the connection nor its
          messages. Storage keys are read from local and session storage in the top frame only; IndexedDB and
          Cache Storage are not read. Trackers that load only after interaction or consent are not seen by a
          passive visit.
          Fingerprinting evidence ends with the visit&apos;s last read, taken once the page goes quiet (or a short
          wait runs out) and the visit&apos;s bounded interactions have run, often within seconds of loading;
          fingerprinting that a page starts after that read is not in its report.
        </p>
        <p>
          A visit that requests Global Privacy Control runs every worker the site asks for, whatever its script
          URL, and puts the signal inside each dedicated worker&apos;s own execution context: the worker is paused
          before its first statement over a DevTools session scoped to the measured page, the property is
          installed inside the worker, and the same evaluation reads it back. Only that readback, testimony from
          inside the worker itself, marks the worker as carrying the signal. A worker the scanner could not attest
          this way still runs, and is not counted as carrying the signal; the visit then says so in its warnings
          and marks its request evidence incomplete. To find workers it never reached, the scanner checks its attaches against two records: a
          count of the workers the page&apos;s documents constructed, and the browser&apos;s own record of the
          dedicated workers the automation layer reports for the page, workers of workers included. A worker
          started by another worker, or built through a constructor the page-side count cannot see, therefore no
          longer stands in for one the scanner never reached. Two narrow gaps remain: a worker inside a frame the
          automation layer cannot place is missing from the browser&apos;s record, so its attach can still offset
          a page worker the scanner never reached, and a dedicated worker started inside a shared worker appears
          in neither record (the shared worker itself is disclosed). <code>SharedWorker</code> is the standing
          case: the browser does not expose shared workers to a page-scoped session, so their execution context
          never carries the signal even though their network requests carry the <code>Sec-GPC</code> header, and
          every such construction is disclosed. A visit without the signal attaches the same session, pauses its
          dedicated workers the same way and installs the same fingerprint observer in them, but not the signal, so
          for attested workers a GPC comparison differs between its two visits in the signal alone; an unattested
          worker is the remaining one-visit asymmetry, and it is disclosed rather than silently passed. Every
          visit, with the signal or without, also holds each shared worker the page starts at its main script,
          through one attacher per browser with a DevTools connection of its own, and installs the same
          fingerprint observer there before the worker&apos;s first statement; no visit installs the signal in a
          shared worker. A shared worker reached only after it began to run, or let run by another DevTools
          client, such as the automation layer&apos;s own, while it was held, is never read, and the visit says its
          fingerprint evidence is incomplete; unless it was already running when reached, it also runs with the
          debugger on for a few milliseconds, until the attacher turns it off. So is one that went away while
          held, before the observer&apos;s install finished: another client may have let it run first.
        </p>
      </section>

      <section className="legal-section">
        <h2>The two bounded interactions of the v1 and v2 scanner</h2>
        <p>
          First, the typing test: the scanner types a synthetic, non-personal test value into up to a handful of
          supported form fields already in the viewport, with native form submission blocked, and watches whether
          that value leaves to a third party in plain, encoded, or hashed form. Focus, input and blur handlers may
          run and send requests. Unsupported, offscreen and failed field attempts are reported as omitted coverage;
          the typing test does not scroll to reach them. Auxiliary pages (a popup, or a link or form that opens a new
          window or tab) are blocked: their requests are left out of the request log and count as lost coverage, so
          the visit&apos;s request evidence reads as incomplete. Navigations started while the typing test runs,
          whether or not the typing test caused them, are blocked too: they are left out of the request log and r2 reports count
          them as lost coverage, so the visit&apos;s request evidence reads as incomplete. One that would have
          carried the test value to a third party leaves the typing test incomplete, and so does a request the typing
          test could not read in full, a field it could not test or that refused the value, a typing test that had no time to
          start or whose own work failed, and a page that left the recorded site before or during the typing test. A page
          that leaves the recorded site keeps only its evidence from before it left, and the families it lost read
          as incomplete: requests, cookies, storage and fingerprinting when it leaves before the scanner has read
          its state, requests and fingerprinting when it leaves while the typing test runs. Newer v1 reports, which have
          no quality block or detector status, record each of these with fixed warnings; v1 reports measured
          before those warnings existed, including every committed one, carry none, so their evidence and typing
          test can read as complete. Second, in consent comparison mode only, the scanner clicks
          one accept-all or
          reject-all control on the cookie banner&apos;s first layer (known consent-platform controls first, then a
          conservative whole-label match). Whenever at least one field accepts the synthetic value, the report says
          how many did; a visit where no field accepted it carries no typed-field count. Consent-comparison reports
          separately disclose which consent platform or labeled control was clicked (naming the control itself when
          that platform&apos;s control may not express the whole choice), that a control was clicked and never visibly responded, that none was found, that none was clicked, or that whether one exists, was found or was clicked is unknown.
        </p>
        <p>
          Early v1 reports counted a click when the scanner sent it. Later versions required a visible reaction from the control. A v1 report cannot tell you which rule applied or whether the site saved the choice. R2 reports also record bounded
          consent-platform readbacks and distinguish a verified registered choice from a contradiction, weak signal,
          unavailable state, or failed check; one disclosed reload can re-read the state, and requests observed during
          that reload phase are excluded from the counts. Every visit&apos;s recorded requests still span before and
          after its click, so even verified r2 wording does not attribute every request to the choice.
        </p>
      </section>

      <section className="legal-section" id="comparisons">
        <h2>Comparisons in v1 and v2 reports</h2>
        <p>
          A comparison is two sequential visits that differ in one declared condition: Global Privacy Control off
          versus on, no blocking versus Brave-list block simulation, or an accept-all versus reject-all consent
          click. From the July 13, 2026 randomization release onward, the two visits run in randomized order so
          time-ordered site behavior is not systematically assigned to the same arm across scans. Post-release v1
          report warnings name the visit that ran first; post-release v2 JSON records <code>AB</code> for baseline
          first or <code>BA</code> for variant first. Comparisons captured before that release used a fixed
          baseline-then-variant order and carry no order record. A report&apos;s comparison section says which visit
          ran first from its order record; without one, it says the order was not recorded and, when the two
          visits&apos; recorded start times differ, names the visit that started first. A before/after pair states
          no order, because its labels already give it. A single two-visit report is not counterbalanced; only an
          aggregate containing independent AB and BA pairs can make that claim. Before any
          comparative wording is used, an eligibility gate checks that both visits completed, hit no recording caps,
          and held the non-compared conditions constant; ineligible pairs render as two independent visits with the
          reasons stated. Differences between two visits can still reflect timing, experiments, caching, consent
          state, or bot detection, so comparison wording stays descriptive: it reports what differed between the
          visits, never that the compared setting caused the difference.
        </p>
        <p>
          Saved reports with published corrections or clarifications remain readable individually. Local temporal
          comparison refuses them because the current comparison format cannot retain their source-report notices.
          A comparison must not silently discard a limitation attached after measurement.
        </p>
      </section>

      <section className="legal-section">
        <h2>The Brave-list blocking simulation in v1 and v2 reports</h2>
        <p>
          Blocking evidence uses Brave&apos;s own ad-block engine (the open-source adblock-rust crate compiled to
          WebAssembly) with the default-enabled Brave Shields filter lists, vendored as a pinned snapshot. Matching
          requests are aborted in this scanner&apos;s browser: Site Behavior Lab&apos;s list-based simulation of
          Brave&apos;s list blocking, not a live Brave-browser visit. It applies every list to every request it
          compares, including a page&apos;s requests to its own site. Brave&apos;s default Standard setting skips most of these
          lists for those requests, so the simulation can differ from Brave Standard there. The page&apos;s own
          main-frame navigations are never blocked or counted as matches, and the later hops of a redirect are not
          compared. Each request is matched with its actual HTTP method against the document
          that initiated it, network rules only (no cosmetic rules). Blocked counts describe this engine and list
          snapshot in the scanner; they do not establish actual Brave behavior or a lower bound on its blocking.
          The report separately states
          filter-list matches, engine-blocked requests, and the total third-party reduction, which are three
          different measurements.
        </p>
      </section>

      <section className="legal-section">
        <h2>Publication and redaction of v1 and v2 reports</h2>
        <p>
          Reports cross a default-deny sanitizer before anything is stored or shared: query strings and fragments
          are stripped in the browser before a scan is even submitted, and stored reports keep only reviewed,
          exact literals for paths, query keys, subdomain labels, cookie names, and storage keys, generalizing
          everything else. Report warnings come from a closed scanner vocabulary, so page-controlled text cannot
          impersonate the scanner. Shared reports live behind unguessable IDs and expire; reports published into
          the versioned public corpus are retained under disclosed age, count, and cohort rules. Reports cited by
          the corrections ledger are pinned against automated corpus pruning.
        </p>
        <p>
          Opening a saved report locally preserves its recorded ID so later corrections remain discoverable;
          it does not verify that a share link is served on the current site. CSV downloads include the source
          report and correction context in a ZIP, including for empty request logs. For comparisons, the CSV
          filename identifies the selected baseline or variant. Extract report.json to reopen the measurement;
          read corrections.json alongside it. The included notices reflect this app build&apos;s ledger, not a
          guarantee that no later correction exists. These downloads are not signed provenance packages.
        </p>
        <p>
          The restart-safe scan path this paragraph describes belonged to the retired <code>POST /api/scan</code>{" "}
          route, so it no longer runs. Restart-safe queue data, when explicitly enabled, was infrastructure state
          rather than report evidence. The
          application encrypted only the normalized scheme, host, and path plus scan options before committing the
          job; the active ciphertext was bounded to 75 minutes and deleted on every terminal outcome. It excluded
          client identifiers, verification and access tokens, headers, cookies, screenshots, observations, and
          results. Unencrypted scheduling metadata contained no target or client identity. Cloudflare recovery
          snapshots could retain application-encrypted copies after active deletion until their own retention window
          expired. This path ran only where its flag, encryption key, private coordinator authentication, and
          coordinator address were set; the rollout procedure also required the privacy disclosure and a live
          lease-expiry test.
        </p>
        <p>
          Encrypted watches depended on private scanner routes that were removed with the retired{" "}
          <code>POST /api/scan</code> route, so they no longer run. An optional encrypted watch scheduled one immediate
          single-mode visit and then independent visits every seven days, with a five-attempt/30-day ceiling. Failed
          pre-admission attempts still consumed that bound. Every due attempt freshly resolved and validated the target
          in Node before the connect-time public-address guard performed the visit; an old public DNS decision was
          never reused. Each result was an ordinary r2 report with the conditions observed on that run. Because live
          report links follow the ordinary seven-day and count retention policy, a watch was a scheduled rescan
          convenience, not a permanent time series or a claim that an observed difference was caused by the passage
          of time.
        </p>
      </section>

      <section className="legal-section" id="corpus">
        <h2>The corpus and percentiles</h2>
        <p>
          Published examples are a curated sample. A statistic can include fewer sites than the
          collection. Check the count of eligible visits for that metric. Incomplete visits can include
          busy pages, so a median among complete visits may differ from one across all sites.
        </p>
        <p>
          Historical findings like &quot;at or above the 90th-percentile mark for third-party domains&quot; use one exact
          measurement cohort: report schema and revision, methodology, tracker catalog, read-time ServiceRole
          taxonomy, metric contract, producer, requested-GPC condition and, on v2 reports, the detector registry
          must all match (the registry is left to the methodology only for the earliest registries, none of which
          ever shared one). Each cohort keeps one newest
          eligible passive lead run per distinct site. Failed or no-response loads, request-incomplete runs,
          accept/reject consent arms, and reserved domains are excluded from statistical measurement; v1 and v2 runs
          can contribute only inside their own exact cohorts. The v4 artifact separately publishes all
          catalog-matched request rows and the third-party tracking-role subset defined by metric-contract-v1.
          Corpus coverage counts distinct sites with a successful single run or primary comparison arm,
          including capped recordings; two successful primary arms still count the site once. A site
          represented only by failed or block-page visits was attempted but is outside that loaded coverage count.
        </p>
        <p>
          Nearly all committed historical corpus reports under <code>public/reports/</code> are frozen schema v1 or
          byte-immutable v2/r2 snapshots preserved read-only alongside the weekly v3 corpus refreshes under{" "}
          <code>public/v3/</code>. Live scans from this site&apos;s scan form emit ScanReport v3 (<code>/v3/reports/&lt;id&gt;</code>),
          and each report page states its own schema generation, so no
          reader has to infer the scanner generation from the measurements.
          Each metric&apos;s measured sample can be narrower still when that evidence family was censored.
          Percentile wording activates only after both the exact methodology cohort and that metric&apos;s own
          distribution contain at least 50 eligible sites; each percentile card names the metric-specific
          denominator. Any report whose exact cohort or metric sample remains below that gate uses fixed reference
          thresholds. Percentile marks use nearest rank. For an even number of sites, a category median
          averages the two middle values, so it can differ from the 50th-percentile mark.
          The wording is anchored to the stored percentile mark, not the percentage of sites strictly below a value,
          because ties can make those different. Site history
          pages compare a site only against its own earlier reports with a compatible schema, method, browser, device,
          filter-list engine/source/count, and known snapshot dates. The dates may differ so the history can describe a
          list refresh; retention alone never makes two reports comparable.
        </p>
      </section>

      <section className="legal-section">
        <h2>Reproducibility</h2>
        <p>
          The scanner, catalog, comparison rules and report interface are open source (AGPL-3.0-or-later).
          Use the recorded conditions and scanner version to interpret a report. You can recompute the published
          statistics from the saved reports and check them against the figures on the site. Repeating a visit
          later can produce a different result.
        </p>
      </section>

      <section className="legal-section" id="trust-boundaries">
        <h2>What you must trust, and what you can check</h2>
        {CLAIM_BOUNDARY && (
          <p>
            <strong>Approved use boundary.</strong> {claimBoundaryParagraph(CLAIM_BOUNDARY)} That is
            this project&apos;s own recorded decision about its output, approved on{" "}
            <time dateTime={CLAIM_BOUNDARY.decidedAt}>{CLAIM_BOUNDARY.decidedAt.slice(0, 10)}</time>{" "}
            and carried in the release manifest rather than asserted here. It holds regardless of how
            much of the chain below verifies. The integrity of a saved report cannot establish
            the accuracy of a detector.
          </p>
        )}
        <p>
          Follow the{" "}
          <a href="https://github.com/iAnonymous3000/site-behavior-lab/blob/main/docs/verify-a-report.md">
            verification guide
          </a>{" "}
          for your report format.
        </p>
        <ul>
          <li>
            <strong>Live v3 reports.</strong> Save the JSON before the link expires.
            Use <code>node bin/sbl.mjs verify</code> with the filename to check consistency.
            An independent digest lets you check whether you have the expected file.
          </li>
          <li>
            <strong>Published v3 samples.</strong> Use the same command with the matching sample manifest
            to check the report and its digests. A report and a manifest from one source could both change.
          </li>
          <li>
            <strong>Historical v1 and v2 reports.</strong> Use <code>npm run verify:report</code> with the report ID
            to check the file against its provenance record, index and the{" "}
            <a href={`${sitePagesBasePath()}/transparency-log.json`}>transparency log</a>. Check any
            OpenTimestamps proof separately. A verified Bitcoin timestamp bounds when an entry existed.
            The log does not cover v3 samples or unlisted reports.
          </li>
          <li>
            <strong>Published files.</strong> For a file listed in a static build, you can check its path
            and digest against the build manifest signed through Sigstore. The commit that published
            a report can differ from the scanner build that collected it.
          </li>
        </ul>
        <p>
          Live scans still depend on the operator. Scheduled checks sample the deployed build and can
          run late or miss intervals. No per-scan record binds an individual visit to an attested image.
          The scanner supplies the report timestamp. Methodology digests identify the declared rules
          and vocabularies. They cannot verify which code ran during a visit.
        </p>
      </section>

      <section className="legal-section" id="detector-calibration">
        <h2>How we measure detector accuracy</h2>
        <p>
          A detector match is an observation, not a verdict. &ldquo;Behavioral fingerprinting heuristics
          matched&rdquo; means the recorded evidence met a documented rule; it does not tell you how often
          that rule is right. Answering that needs a calibration study: a set of sites labelled
          independently of the detector, so its answers can be counted against reference answers and turned
          into a precision and a recall.
          {" "}
          <strong>
            {calibration.calibrationRateClaimsAvailable
              ? "Some studies meet the publication requirements for this release."
              : "No detector in this release has a published precision or recall."}
          </strong>{" "}
          The repository holds {calibration.calibrationStudies} committed{" "}
          {calibration.calibrationStudies === 1 ? "study" : "studies"}; the{" "}
          <Link href="/catalog/" prefetch={false}>evidence register</Link> lists the studies and explains which
          results qualify for publication. These studies measure the historical v1/v2 scanner.
          They cannot establish accuracy rates for v3 reports.
        </p>
        <p>
          The bar is deliberately high, because a number nobody can check is worse than no number. A study
          must be <strong>declared before it collects</strong>: the plan, the frame, and the sealed
          reference labels are all committed and timestamped before the first scan runs, so nobody can
          choose a population or a label after seeing how the detector did. Labels come from independent
          reviewers who never see the detector&apos;s answer, with a separate blind tiebreaker precommitted
          for disagreements. Accuracy estimates require independent, randomly sampled cases.
          A failed capture stays in the study. It cannot count as evidence that a detector found nothing.
          The approved plan for new studies sets rules per detector. Unresolved cases widen the range of
          possible results for accuracy claims. Other studies measure only sensitivity or agreement with
          particular rules.
        </p>
        <p>
          The current publication check supports only complete two-class studies. Each of the four groups
          (reference present or absent, prediction positive or negative) must include at least{" "}
          {MEASUREMENT_CALIBRATION_MINIMUM_CLASS_DENOMINATOR} cases. A Wilson 95% interval can be at most
          plus or minus {Math.round(MEASUREMENT_CALIBRATION_MAXIMUM_WORST_CASE_HALF_WIDTH * 100)} percentage points.
        </p>
        <p>
          We recheck each study against the build, detector, registry, methodology, normalization, catalogs,
          filter lists, Node and Playwright it measured. Chromium, operating system and architecture are checked
          against the study’s runtime record. A change to the live server or its network location alone does
          not withdraw an earlier result. Interpret rates only under the study’s recorded conditions.
        </p>
        <p>
          Two things that would otherwise read as detector error are declared as limits instead.
          Coverage boundaries name the surfaces never instrumented, so their absence is never evidence of
          absence. And the operator ceremonies that make a study releasable, sealing labels under separate
          authenticated identities, a protected reveal environment, a controlled single-use runner, and
          isolated attestation, are human steps outside this codebase; until they run, a study can be
          complete and still not publish.
        </p>
      </section>

      <section className="legal-section" id="schema-errata">
        <h2>Published schema errata</h2>
        <p>
          ScanReport v2 revisions r1 and r2 are immutable, so two wording corrections are published here instead of
          silently changing their JSON Schema bytes. E1: an advanced-matching identifier is recorded only when its
          parameter carries a non-empty value; the scanner inspects that value transiently for emptiness but never
          persists, exposes, interprets, or hash-validates it. E2: <code>AB</code> and <code>BA</code> describe which arm
          ran first in one randomized pair; one pair is not counterbalanced. The complete, versioned errata log is in
          the{" "}
          <a href="https://github.com/iAnonymous3000/site-behavior-lab/blob/main/docs/scan-report-v2-rfc.md#errata">
            ScanReport v2 RFC
          </a>
          .
        </p>
      </section>
      <p className="method-note"><a href="#guide">Back to the guide</a></p>
    </div>
  );
}

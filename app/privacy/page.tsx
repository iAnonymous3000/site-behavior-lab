import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { DEFAULT_REPORT_MAX_COUNT, REFERENCE_REPORT_MIN_SURVIVAL_MINUTES } from "@/lib/report-share-retention";
import { DEFAULT_V3_REPORT_MAX_AGE_DAYS } from "@/lib/v3/share-retention";
import { SiteChrome } from "../_components/site-chrome";
import "@/app/_design/reading-imports";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  title: "Privacy & data handling",
  description:
    "How Site Behavior Lab handles website visits, reports and questions sent through its read-only plugin. See what is shared, what is stored and your choices.",
  path: "/privacy/"
});

export default function PrivacyPage() {
  return (
    <SiteChrome shellClassName="da">
      <div className="legal-page">
      <header className="legal-header">
        <p className="eyebrow">Privacy &amp; data handling</p>
        <h1>How your scans are handled</h1>
        <p>Using an assistant? <Link href="/plugin/privacy/" prefetch={false}>Read the plugin privacy policy</Link>.</p>
        <p>
          Scan public pages only. Anyone with a live report link can read it. Avoid private links and addresses
          that identify you, even if the sensitive detail is in the host name or path.
        </p>
      </header>

      <section className="legal-section">
        <h2>What leaves your browser when you scan</h2>
        <p>
          These rules describe submissions through the website. If you use the API directly, remove sensitive
          details before sending the address.
        </p>
        <ul>
          <li>
            <strong>The website sends the origin and path.</strong> Before the request leaves your
            browser, the query string (everything after <code>?</code>) and fragment (after <code>#</code>) are
            stripped. <code>example.com/account?user=you&amp;token=abc</code> becomes{" "}
            <code>example.com/account</code>. The form refuses addresses containing a username or password.
          </li>
          <li>
            <strong>Your scan options</strong> include a device profile, region, Global Privacy Control (GPC)
            setting, typing preference and requested comparisons. The homepage offers one comparison at a time.
            The public scanner accepts up to two. A random request identifier helps your browser check that
            the reply belongs to this scan. It stays out of the report and the visit to the target.
          </li>
          <li>
            <strong>A Cloudflare Turnstile token</strong>, used to confirm the request is not automated abuse (see
            Third parties below).
          </li>
          <li>
            <strong>A scanner access key, only on a gated deployment.</strong> If an operator requires this key, it is
            sent to that scanner only when you submit a scan or online investigation. The page keeps it in memory while open.
            It is not placed in local or session storage, and a reload requires it again.
          </li>
        </ul>
      </section>

      <section className="legal-section" id="public-connector">
        <h2>Using an AI assistant</h2>
        <p>
          The optional <Link href="/agents/#connector" prefetch={false}>public evidence connector</Link> runs
          on Cloudflare. Your AI provider can see the prompt, tool calls and results. The Worker receives
          each call, including general topic words or a domain, and the calling client’s network information.
          The connector matches published entries in memory. It has no search log, does not store the
          arguments and never opens a live website or private case. Providers and infrastructure may keep
          their own records. Do not send sensitive queries, private links, evidence files or credentials.
          Read the <Link href="/plugin/privacy/" prefetch={false}>plugin privacy policy</Link> for retention,
          data controls and support.
        </p>
        <p>
          You can use the investigation desk without an AI provider. Opening a public review or source link
          can reveal which resource you selected to its host. A proposal link carries a topic and
          gives no permission. A person must choose the website and authorize any visits.
        </p>
        <p>
          The separate <Link href="/agents/#private" prefetch={false}>local evidence reader</Link> works
          on one selected file. It starts with counts and coverage. The cited option includes site names,
          dates, statements, selected paths, destination labels and evidence references. Both copies
          exclude private case entries. A connected client may still send data to its provider.
          Review the copy and client settings before sharing.
        </p>
      </section>

      <section className="legal-section" id="online-investigation">
        <h2>Investigating a website online</h2>
        <p>
          <Link href="/investigate/live/" prefetch={false}>Investigate online</Link> runs a separate study.
          Enter a public domain without account details, paths, queries or fragments. The review page clears
          its prefilled address from the URL. Confirming permission loads Cloudflare Turnstile. On submission,
          the Lab receives the website origin, permissions, a random request ID and the verification token.
          Turnstile runs on the live page. Use the separate investigation desk to open private files.
        </p>
        <p>
          The scanner visits from its own network. It uses fresh, signed-out browser profiles, reads public
          notices, follows selected same-origin HTTPS links to cookie and vendor documents, and checks
          signals and storage. With your authorization it may select and save a supported
          refusal, leave other defaults unchanged and revisit pages. An optional test adds random query and
          fragment markers. Sites, scripts and their providers can receive and record activity, including
          the refusal or markers. A canceled request cannot undo earlier visits.
        </p>
        <p>
          On managed infrastructure, the scanner can check its own network against the Lab’s edge
          before and after a study. The edge sees the scanner connection. The check includes no study ID,
          tested domain or investigator IP address. Downloads may include the scanner country and US
          state, plus separate region hints from the site. The US start option can consume an attempt
          even when it stops before the first visit.
        </p>
        <p>
          The scanner processes addresses, response data, headers and cookies in memory. It streams a
          reduced result back to this tab without creating a report-store copy or share link.
          Downloads include domain names, selected public paths, the request ID, timestamps, recognized
          statements, catalog terms, text digests, field categories and profile-specific identifier aliases.
          The study checks selected analytics cookie writes and whether events contain the exact page address.
          It can sample a signal in embedded frames and workers.
          It records flags and reduced source domains. It discards the compared values. The browser can
          read collapsed disclosures without clicking them. It reduces script call sites to domain labels,
          per-visit numbers and line and column positions. Downloads omit raw script URLs, stack traces,
          headers, cookie values, request bodies and marker values. Keep these files private.
        </p>
        <p>
          For a new hosted study, the scanner signs a receipt covering the evidence, settings, start time
          and scanner revision. It stores its signing key separately from the report. Opening a file checks
          the signature locally when present. If you choose <strong>Check scanner key</strong>, your browser
          asks the configured scanner for its public key. The scanner can see that request and your IP
          address. The check sends no report, tested domain, request ID or digest. You can instead compare
          the key fingerprint offline.
        </p>
        <p>
          A separate quota ledger records a client hash and admission time under a random row number
          so the scanner can reverse an admission if it has no slot. The ledger contains no study ID or
          tested domain. It checks a rolling 24-hour
          window and prunes older rows on subsequent quota checks. Other service limits and infrastructure
          logs still apply. Closing the tab ends access to the streamed result unless you saved it.
        </p>
      </section>

      <section className="legal-section">
        <h2>Investigating a saved visit</h2>
        <p>
          Loading <Link href="/investigate/" prefetch={false}>Investigate</Link> downloads the viewer and a public
          example. After it loads, you can disconnect before opening a file. It reads selected files in this tab
          without uploading them, loading addresses from the report or saving your case in browser storage.
          Checking a digest happens locally too. A file or digest can identify a case.
        </p>
        <p>
          The Sites search stays in this tab. In the live report index, choosing Apply filters sends the
          domain search and selected filters to the scanner. Loading more results or refreshing repeats the applied filters.
          If you paste a full HTTP or HTTPS address into the domain filter, the browser sends
          only the hostname. Use public vendor and organization names. Leave out private details.
        </p>
        <p>
          Find evidence searches the public snapshot in your tab. Reviewing a new scan or investigation
          passes the domain to a separate form in a URL fragment, which browser history or extensions may record.
          You decide whether to submit it. A downloaded test plan contains the page paths you entered.
          The public Mozilla study contains a separate set of reduced test observations.
        </p>
        <p>
          Private cases contain the original evidence you import, your local notes, roles, dates, fingerprints
          and any transfer details or policy snapshots you record. Case downloads are unencrypted. Keep them in a secure location.
          The optional timestamp command prepares a request locally. If you submit it, your chosen service can see
          the salted commitment and connection details. Keep the file, salt and receipt private.
          A counts-only brief can still be recognizable. Drafts may name the site and specific observations.
          Inspect files before sharing. The Lab sends no draft and contacts no recipient on your behalf.
        </p>
        <p>
          Clear all removes the open reports from the view. It cannot erase files, downloads, screenshots,
          extension records or copies the operating system may keep. Exported notes include request positions,
          phases and outcomes. Someone with the original report may be able to match them.
        </p>
        <p>
          The optional <code>record</code> command visits a page from your computer in a fresh browser context.
          The site and other hosts it contacts may see your network address. Keep the file private.
          It includes a reduced report and references to requests associated with script activity.
          Ordinary v3 reports can include function names in call stacks. Local recordings omit those names.
          Avoid sensitive addresses, logged-in pages and shared folders.
        </p>
        <p>
          The optional <code>journey</code> command makes repeated visits from your network. A settings plan
          can change choices in those disposable profiles only when you pass <code>--allow-choices</code>.
          Page scripts may send requests. The local tool examines selected request headers, payloads, cookies
          and attribution fields in memory. It saves the site name, reduced destinations, event labels,
          timings, flags and profile-local aliases. Keep the plan, file and exports private.
          The Lab does not receive the results. The <code>findings</code> command works offline.
        </p>
      </section>

      <section className="legal-section">
        <h2>Local PageGraph imports</h2>
        <p>
          Opening a paired PageGraph <code>.graphml</code> and <code>.meta.json</code> file is a browser-only import.
          The raw artifact bytes are read in your tab and are not sent to the scanner or stored by this service. The
          normalized local report also omits the source-artifact digest so separately shared reports cannot be linked
          back to the same raw capture by that fingerprint.
        </p>
        <p>
          Treat raw PageGraph files as sensitive before selecting or sharing them: captures can contain request
          headers, URLs, storage identifiers, or other page-controlled values. Site Behavior Lab emits only the
          privacy-reduced request evidence supported by this importer and marks cookie, storage, fingerprinting,
          detector, and consent families unsupported.
        </p>
      </section>

      <section className="legal-section">
        <h2>What the scan itself does</h2>
        <p>
          Single mode requests one visit. Each comparison adds a separate visit, for up to three visits per
          attempt on the public scanner. The site sees traffic from the scanner. Each visit can record network
          requests, cookie names, storage keys and browser API calls.
        </p>
        <p>
          The scanner can briefly compare cookie values in memory and match a stored cookie name to a response
          or a script write attempt. The report omits the values, their comparison hashes and raw cookie headers.
        </p>
        <p>
          If the shared Chromium browser disconnects and time remains, the scanner may retry the whole set of
          visits once. The site may see traffic from both attempts, even for a visit that already finished. The
          report uses visit records from the final attempt. If you stop waiting, lose the response or receive a
          reply your browser cannot verify, a visit may already have happened and the scanner may have saved
          a report. Stopping does not delete a report. Submitting again starts a new scan.
        </p>
        <ul>
          <li>
            <strong>Consent.</strong> The homepage scanner observes consent controls without clicking them.
            Older reports can still describe attempts to accept or reject a banner.
          </li>
          <li>
            <strong>Typing.</strong> Typing is off by default. If you turn it on, each visit can try a made-up
            value in up to six eligible fields. The scanner tries to skip search and suggestion controls
            but can misidentify a field. It does not submit forms. Page scripts can send the value or
            trigger other actions as soon as it is entered.
            The typing test never navigates away to trigger transmissions that occur only when the page closes.
            A skipped or incomplete check cannot rule out a transmission.
          </li>
          <li>
            <strong>Policy.</strong> Only the lead visit may open a linked privacy policy in a separate tab through
            the same network guard. Those requests fall outside the main counts. The link may be missing, the
            page unreadable or its text cut short. The report can include short, redacted quotes.
          </li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>What is stored, and for how long</h2>
        <ul>
          <li>
            The homepage scanner saves live v3 reports as unlisted shares. It removes usernames, passwords, queries
            and fragments from report URLs. It masks recognized email addresses, tokens, typing test values,
            some date and phone formats, and values following labels such as “patients”. Names and short codes
            can still look like ordinary page titles. The full host name, including subdomains, and ordinary path segments can remain visible.
            Long paths may be shortened. Reports can include cookie and storage names, with recognized tokens
            masked. They omit cookie and storage values. The scanner requests the address sent by the form and
            saves a reduced version. Check the report before sharing it. Redaction can miss sensitive details.
          </li>
          <li>
            On the public scanner, live v3 share reports <strong>expire after {DEFAULT_V3_REPORT_MAX_AGE_DAYS} days</strong>.
            There is no share-count cap. Self-hosted scanners can choose a shorter lifetime and refuse new saves
            at a capacity limit. Each link keeps its original deadline, shown on the report.
            After expiry the scanner stops serving the report. Cleanup of stored
            copies and cached PDFs can happen later. Copies others saved can outlast the link.
            The legacy report store for archived v1/v2 shares has an operator-configurable age. The reference deployment
            keeps only the newest{" "}
            {DEFAULT_REPORT_MAX_COUNT} shares, never pruning a share less than{" "}
            {REFERENCE_REPORT_MIN_SURVIVAL_MINUTES} minutes old so a burst of saves can briefly hold more than{" "}
            {DEFAULT_REPORT_MAX_COUNT}.
          </li>
          <li>
            The historical v1/v2 directory and the separately published v3 seed reports are public research
            collections. Neither follows the live-share expiry policy. A refresh replaces the v3 examples on the site,
            while earlier versions remain in the repository history. The historical directory has its own
            retention rules. Historical reports cited by the corrections ledger are pinned against automated
            pruning. See <Link href="/corrections/" prefetch={false}>how to report a problem</Link> without exposing a private link.
          </li>
          <li>
            <strong>A live scan writes no recovery record in this tab.</strong> A live scan now finishes in a single
            request, so the page saves no job ID, status path, or report ID in browser <code>sessionStorage</code>.
            The short-lived recovery record that earlier scans kept there belonged to the retired <code>POST /api/scan</code>{" "}
            route. It never contained the scanned address, options, access key, Turnstile token, report, screenshot,
            or page evidence, and it was valid for at most 75 minutes.
          </li>
          <li>Reports do not include your client IP address or an account ID.</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>Retired scan features</h2>
        <p>
          Restart-safe execution belonged to the retired <code>POST /api/scan</code> route, so it no longer runs.
          Its queue could retry an interrupted job once. The live browser retry described above operates only
          within the current request.
        </p>
        <ul>
          <li>
            <strong>Restart-safe queue state was separate from a report.</strong> This mode belonged to the retired{" "}
            <code>POST /api/scan</code> route, so it no longer runs and no new queue record can be created. It ran only
            where the deployment enabled its durable-jobs flag and supplied the application encryption key, the
            private scanner-coordinator credential, and the coordinator address; the rollout procedure also required
            a live lease-expiry recovery test.
            When enabled, the application encrypted a job record before committing it to Cloudflare Durable Object
            storage and before returning the scan&rsquo;s acceptance response. The encrypted record contained only the
            address&rsquo;s scheme, host, and path (no query string or fragment) plus the selected device and run-mode
            options. It was kept for at most 75 minutes and removed from the active database as soon as the job
            succeeded, failed, expired, or was cancelled.
          </li>
          <li>
            The encrypted queue record never contained your IP address or client hash, Turnstile or access tokens,
            authorization or other request headers, cookies, screenshots, page evidence, or scan results. Bounded
            operational metadata (opaque job and report IDs, timestamps, status and progress, attempt count, and
            lease/fencing fields) was stored separately without application encryption and contained neither the
            target address nor a client identifier. After an active encrypted record was deleted, copies of its
            ciphertext could remain temporarily in Cloudflare&rsquo;s platform recovery snapshots until Cloudflare&rsquo;s
            own backup-retention window expired. Those copies remain application-encrypted.
          </li>
          <li>
            Each scanner registry can still hold up to 500 pairs of old job and report IDs,
            with run counts and creation times. It stores no site address or client identifier.
            Retiring the job routes also stopped automatic deletion of these entries.
          </li>
          <li>
            <strong>Encrypted scheduled rescans no longer run.</strong> They depended on private scanner routes that
            were removed with the retired <code>POST /api/scan</code> route, so no scheduled rescan can be created or
            run. Where the feature was enabled, one single-mode scan ran immediately and then at a fixed seven-day
            cadence, for at most five total runs (the immediate scan was the first, so at most four scheduled rescans
            followed) or 30 days. Failed pre-admission attempts still consumed that bound. The exact query-free address
            and its device/GPC options were application-encrypted with a separate Worker-only key. The service stored
            an opaque watch ID, only a cryptographic digest of the 256-bit control capability, and bounded
            scheduling/run metadata; it did not link the watch to an IP address, client hash, account, or Turnstile
            token. A stored watch&rsquo;s metadata can still be read, and the watch deleted, with its control
            capability while the feature is off.
          </li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>Rate limiting and abuse prevention</h2>
        <p>
          To keep the public scanner available, requests are rate-limited per client. Your IP address is used
          for that limit and for the Turnstile bot check. For the limit, the scanner stores a SHA-256 hash derived
          from the address in its rate-limit entries, which cover windows of ten seconds, one minute and one UTC
          day, and removes each entry on a later request after its window has ended. That hash stands for the address and does not
          make it anonymous. The scanner&apos;s container also holds the address in memory for its own one-minute
          limits. Neither the address nor the hash is attached to stored reports or used to profile or track you
          across visits. The restart-safe job record of the retired <code>POST /api/scan</code> route did not copy
          or link either the IP address or its rate-limit client hash; a replay was the same admitted job, so it did
          not repeat the Turnstile check or charge the scan quota again. Scheduled rescan execution used a small
          global daily budget rather than a stored per-IP identity.
        </p>
      </section>

      <section className="legal-section">
        <h2>Third parties</h2>
        <ul>
          <li>
            <strong>Cloudflare</strong> provides hosting, network protection, and the Turnstile check. The Turnstile
            token (and, for that check, your IP) is processed by Cloudflare under its own terms. Where restart-safe jobs
            or scheduled rescans were enabled, Cloudflare also hosted their application-encrypted records and
            non-content scheduling metadata. Neither feature can create a new record now. Cloudflare still hosts any
            watch record that remains, and after one is deleted its platform recovery snapshots can keep encrypted
            copies for Cloudflare&rsquo;s backup-retention window.
          </li>
          <li>
            <strong>Service logs.</strong> When you use the scanner or open a report, Cloudflare can record your
            IP address and the path you requested. That path can contain an unlisted report ID. These records
            are separate from the saved report. Cloudflare keeps{" "}
            <a href="https://developers.cloudflare.com/workers/observability/logs/workers-logs/" rel="noreferrer">
              Workers Logs
            </a>{" "}
            for up to seven days. We configure the scanner to keep operational diagnostics at the edge,
            disable automatic request logging for the Worker and turn off separate container logs.
            Other network and security records can have different retention periods.
            The <a href="https://github.com/iAnonymous3000/site-behavior-lab/blob/main/docs/provider-review.md"
              rel="noreferrer">dated provider checks</a> describe which logs were enabled and which
            deletion rules were configured. They cannot show when a particular record was erased.
          </li>
          <li>
            <strong>The site you scan</strong> receives the automated visit and may log it like any other request,
            but it receives the scanner&rsquo;s request, not your browser session or IP.
          </li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>Colour theme</h2>
        <p>
          The site follows your device setting. Choosing the other theme saves
          “light” or “dark” in this browser’s local storage under <code>sbl-theme</code>
          {" "}for this site only. The choice stays here until you switch back to
          the device colour or clear site data. We do not send it to the scanner.
        </p>
      </section>

      <section className="legal-section">
        <h2>What this site does not do</h2>
        <ul>
          <li>No accounts, sign-ups, or passwords.</li>
          <li>No advertising, analytics profiles, or cross-site tracking cookies of our own.</li>
          <li>No selling, renting, or sharing of scan data with data brokers.</li>
          <li>No storing of the query strings or fragments you remove before scanning.</li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>Open source and self-hosting</h2>
        <p>
          Site Behavior Lab is open source, so all of the above is verifiable in the code rather than taken on trust.
          Anyone running their own instance controls their own storage and retention. This statement describes the
          reference deployment&rsquo;s defaults and may be updated as the tool changes.
        </p>
      </section>

    </div>
    </SiteChrome>
  );
}

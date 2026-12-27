"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { ElapsedTime } from "@/app/_components/visit-wait";
import { TurnstileCheckV3 } from "@/app/_components/v3/TurnstileCheckV3";
import { LIVE_SCAN_API_BASE, LIVE_SCAN_ENABLED, LIVE_SCAN_TURNSTILE_SITE_KEY, scannerApiUrl } from "@/app/client-runtime";
import { LatestClientOperation } from "@/lib/client-fetch-policy";
import { proposal, topics, type Topic } from "@/lib/v3/cases/proposal";
import { CONDITION } from "@/lib/v3/journey/findings";
import { InvestigationProblem, requestInvestigation } from "@/lib/v3/online/client";
import type { Bundle } from "@/lib/v3/online/evidence";
import { DOCUMENT } from "@/lib/v3/online/observations";
import {
  INVESTIGATION_COST, INVESTIGATION_LIMITS, ONLINE_VERSION, RUN_MS, visitCeiling, siteMessage, websiteOrigin
} from "@/lib/v3/online/protocol";
import type { Progress } from "@/lib/v3/online/record";
import { VisitReviewBoundary } from "../inspector";
import { OnlineReport } from "../online-report";
import { useLeaveWarning } from "../use-leave-warning";
import { BrowserControls } from "../browser-controls";
import s from "../investigate.module.css";
import c from "../online.module.css";

const topicNames: Record<Topic, string> = {
  signals: "Privacy signals",
  refusal: "After a refusal",
  policy: "Policy disclosures",
  markers: "URL sharing"
};

function current(p: Progress) {
  if (p.phase === "discovery") {
    if (p.document === "vendors" || p.document === "cookie-notice") return "Checking a document linked from a privacy notice";
    return "Looking for privacy notices and controls";
  }
  if (p.round === 3) return "Checking the homepage in a fresh profile · " + CONDITION[p.variant];
  if (p.role === "reopened" || p.role === "opt-out-reopened") return "Reopening in the same profile";
  if (p.role === "prior") return "Measuring before a later refusal";
  if (p.variant === "analytics-off") return "Testing a supported refusal";
  if (p.variant === "gpc-analytics-off") return "Testing a refusal with GPC";
  return CONDITION[p.variant];
}

function Running({ domain, update, stop }: { domain: string; update: Progress | null; stop: () => void }) {
  return <div className={c.running}>
    <div className={s.kicker}>Investigation in progress · <ElapsedTime /></div>
    <h2><bdi>{domain}</bdi></h2>
    <div role="status" aria-live="polite" aria-atomic="true">
      {update ? <>
        <p>{current(update)}</p>
        <p>Visit {update.number} · {DOCUMENT[update.document]}{update.phase === "experiment" && " · Round " + update.round}</p>
      </> : <p>Checking access and preparing the browser…</p>}
    </div>
    <p className={s.muted}>Keep this tab open. The number of visits depends on what the site offers.
      Stopping can preserve completed visits here. Leaving the page clears them.</p>
    <button type="button" onClick={stop}>Stop investigation</button>
  </div>;
}

export function LiveInvestigation({ base }: { base: string }) {
  const [suggested, setSuggested] = useState<ReturnType<typeof proposal>>(null);
  const [operation] = useState(() => new LatestClientOperation());
  const [target, setTarget] = useState("");
  const [domainTouched, setDomainTouched] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [choices, setChoices] = useState(false);
  const [repeat, setRepeat] = useState(false);
  const [markers, setMarkers] = useState(false);
  const [requireUS, setRequireUS] = useState(false);
  const [token, setToken] = useState("");
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const [update, setUpdate] = useState<Progress | null>(null);
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [saveConfirmed, setSaveConfirmed] = useState(false);
  const unsaved = !!bundle && !saveConfirmed;
  useLeaveWarning(running || unsaved);
  const pending = useRef(false);
  const website = useRef<HTMLInputElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const stop = useRef<AbortController | null>(null);
  const focus = useRef<HTMLHeadingElement>(null);
  const origin = websiteOrigin(target);
  const widget = LIVE_SCAN_TURNSTILE_SITE_KEY;
  const ready = !!(origin && authorized && (!widget || token));
  const invalidDomain = domainTouched && !!target && !origin;
  const blockedReason = !origin ? "Enter a public domain to choose and authorize checks." :
    !authorized ? "Confirm permission for these checks to start." :
    widget && !token ? "Complete the browser check to start." : "";
  const eligible = !!origin?.startsWith("https://");
  function requirePermission() {
    setAuthorized(false);
    setToken("");
    setError("");
  }
  function clearActiveChecks() {
    setChoices(false);
    setRepeat(false);
    setMarkers(false);
    requirePermission();
  }

  function cancel() {
    operation.cancel();
    pending.current = false;
    stop.current = null;
    setSaveConfirmed(false);
    setDomainTouched(false);
    setRunning(false); setUpdate(null); setKey("");
    setSuggested(null); setRequireUS(false); setBundle(null); setTarget(""); clearActiveChecks();
  }
  useEffect(() => {
    const hash = window.location.hash;
    if (hash.startsWith("#review=")) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
      const request = proposal(hash.slice(8));
      setSuggested(request);
    } else if (hash.startsWith("#site=")) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
      if (hash.length <= 1024) {
        const parsed = new URLSearchParams(hash.slice(1));
        const value = parsed.get("site");
        if (value && [...parsed].length === 1 && websiteOrigin(value) === value) setTarget(value);
      }
    }
    const clear = () => flushSync(cancel);
    window.addEventListener("pagehide", clear);
    return () => { operation.cancel(); window.removeEventListener("pagehide", clear); };
  }, [operation]);
  useEffect(() => {
    if (running || bundle) focus.current?.focus();
    else if (error) message.current?.focus();
  }, [running, bundle, error]);
  function submit(e: FormEvent) {
    e.preventDefault();
    setDomainTouched(true);
    if (!ready || !origin || pending.current || !LIVE_SCAN_ENABLED) return;
    const id = crypto.getRandomValues(new Uint8Array(16));
    const requestId = Array.from(id, b => b.toString(16).padStart(2, "0")).join("");
    pending.current = true;
    const requestedStop = new AbortController();
    stop.current = requestedStop;
    void operation.run(signal => {
      const cancel = () => requestedStop.abort();
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
      return requestInvestigation(scannerApiUrl, {
        origin, authorized: true, version: ONLINE_VERSION, requestId, choices: eligible && choices, markers,
        repeat: eligible && choices && repeat, ...(requireUS ? { requireUS: true as const } : {})
      }, token, key.trim(), requestedStop.signal, p => { if (!signal.aborted) setUpdate(p); },
      (LIVE_SCAN_API_BASE || window.location.origin) === "https://scan.sitebehavior.org")
        .finally(() => signal.removeEventListener("abort", cancel));
    }, {
      onStart: () => { setRunning(true); setError(""); setToken(""); setKey(""); setUpdate(null); },
      onSuccess: setBundle,
      onError: issue => setError(issue instanceof InvestigationProblem ? issue.message :
        "The connection ended or the evidence could not be verified. Some visits may have run. Starting again makes a new investigation."),
      onSettled: () => { pending.current = false; stop.current = null; setRunning(false); setAuthorized(false); setToken(""); }
    });
  }

  return <div className={s.desk}>
    <div className={c.bar}>
      {running || bundle
        ? <a href={base + "/investigate/"} target="_blank" rel="noreferrer">Investigation desk (new tab)</a>
        : <a href={base + "/investigate/"}>Investigation desk</a>}
      {bundle && <button type="button" onClick={() => {
        if (unsaved && !window.confirm("Clear this investigation? Any results you haven't saved as evidence JSON will be lost.")) return;
        flushSync(cancel);
        website.current?.focus();
      }}>Clear and start over</button>}
    </div>
    <header className={s.intro}>
      <h1 ref={focus} tabIndex={-1} className={bundle ? s.srOnly : undefined}>{bundle ? "Privacy investigation" : running ? "Measuring site behavior" : "Investigate a website online"}</h1>
      {!running && !bundle && <p>Find out what a signed-out visitor sends, which requests continue after a refusal and what changes on a return visit.</p>}
    </header>
    {!LIVE_SCAN_ENABLED ? <p className={s.notice}>Live checks are unavailable on this copy. Open saved evidence at the investigation desk.</p> :
      bundle ? <VisitReviewBoundary><OnlineReport bundle={bundle} onSaveConfirmation={setSaveConfirmed}>
        <p className={s.notice}>To add notes or compare a retest, save the evidence JSON. Use <strong>Open report</strong> on the{" "}
          <a href={base + "/investigate/"} target="_blank" rel="noreferrer">investigation desk (new tab)</a>.
          It can open your files without loading the live page’s bot check.</p>
      </OnlineReport></VisitReviewBoundary> :
        running ? <Running domain={origin ?? ""} update={update} stop={() => stop.current?.abort()} /> :
          <div className={c.setup}>
            <form autoComplete="off" onSubmit={submit}>
              <BrowserControls base={base} label="Study plans and live visits">
              <label className={c.field} htmlFor="live-question">Choose a question (optional)
                <select id="live-question" className={c.selector} value={suggested?.topic ?? ""}
                  onChange={e => { setSuggested(proposal(e.currentTarget.value)); clearActiveChecks(); }}>
                  <option value="">General investigation</option>
                  {topics.map(topic => <option key={topic} value={topic}>{topicNames[topic]}</option>)}
                </select>
              </label>
              {suggested && <div className={s.notice} aria-live="polite">
                <strong>Proposed question · {suggested.question}</strong>
                <p>{suggested.steps}</p>
                <p>Changing this question resets active checks and permission. Review the plan below before starting.</p>
              </div>}
              <label className={c.field} htmlFor="live-domain">Public website
                <input ref={website} id="live-domain" type="text" maxLength={512} autoCorrect="off" autoCapitalize="off" inputMode="url"
                  placeholder="example.org" autoComplete="off" aria-invalid={invalidDomain} value={target} spellCheck={false}
                  aria-describedby={invalidDomain ? "live-domain-error" : undefined}
                  onBlur={() => setDomainTouched(true)}
                  onChange={e => { setDomainTouched(false); setTarget(e.currentTarget.value); clearActiveChecks(); }} />
              </label>
              {invalidDomain && <p id="live-domain-error" role="alert">{siteMessage}</p>}
              <fieldset className={c.permissions}>
                <legend>Checks for this investigation</legend>
                <p>Compare default behavior, Global Privacy Control (GPC) and Do Not Track (DNT) in fresh browser profiles.</p>
                <label><input type="checkbox" checked={choices && (!origin || eligible)} disabled={!!origin && !eligible}
                  onChange={e => { setChoices(e.currentTarget.checked); setRepeat(false); requirePermission(); }} />
                  <span>Test supported refusals and reopen the page. This can save a choice in the test browser, including through a same-origin frame or web component. Other settings may stay at their defaults.</span>
                </label>
                {!!origin && !eligible && <p>Choice tests require HTTPS.</p>}
                {choices && (!origin || eligible) && <label>
                  <input type="checkbox" checked={repeat} onChange={e => { setRepeat(e.currentTarget.checked); requirePermission(); }} />
                  <span>Prioritize repetition. Repeat supported Preference, telemetry and GPC with refusal checks
                    in fresh profiles. Some one-off diagnostics may be skipped to stay within the same visit limit.</span>
                </label>}
                <label><input type="checkbox" checked={markers} onChange={e => { setMarkers(e.currentTarget.checked); requirePermission(); }} />
                  <span>Use random URL markers to see whether query or fragment values travel onward.</span>
                </label>
                <label><input type="checkbox" checked={requireUS} onChange={e => {
                  setRequireUS(e.currentTarget.checked); requirePermission();
                }} />
                  <span>Require a US scanner network at the start. If the placement and network checks do not agree on the US, stop before visiting. This attempt can still count toward the limit.</span>
                </label>
                <button type="button" onClick={clearActiveChecks}>Observe only, without refusals or markers</button>
              </fieldset>
              <div className={c.access}>
                <p aria-live="polite"><strong>Study plan</strong> · Up to {visitCeiling(choices && (!origin || eligible), markers)} visits.
                  {" "}{choices && (!origin || eligible) ? (repeat ? "Repeat supported refusals." : "Test supported refusals.") : "Leave choices untouched."}
                  {" "}{markers ? "Include random URL markers." : "No URL markers."}
                  {requireUS && " US start required."}</p>
                <div className={c.commitment}>
                  <p><strong>Keep this tab open for up to {RUN_MS / 60000} minutes.</strong> Save the evidence here.
                    We don’t create a report link or keep a copy in the report store. Operational logs and rate-limit records may remain.</p>
                  <p>Each study uses {INVESTIGATION_COST} units of shared scan capacity.
                    Up to {INVESTIGATION_LIMITS.clientDay} starts per client in 24 hours, at least {INVESTIGATION_LIMITS.clientMinutes} minutes apart.</p>
                </div>
                <label><input type="checkbox" checked={authorized} disabled={!origin}
                  onChange={e => { setAuthorized(e.currentTarget.checked); setToken(""); setError(""); }} />
                  <span>I have permission to test <strong><bdi>{origin || "this website"}</bdi></strong> and authorize these checks.</span>
                </label>
                {!!widget && <p className={s.muted}>Confirming permission loads Cloudflare Turnstile for abuse prevention.</p>}
                {authorized && widget && <TurnstileCheckV3 siteKey={widget} resetNonce={0}
                  onToken={setToken} onError={message => setError(message ?? "")} />}
                {!widget && <details><summary>Scanner access key, if required</summary>
                  <label className={c.field}>Access key<input type="password" autoComplete="off" value={key}
                    onChange={e => setKey(e.currentTarget.value)} /></label>
                </details>}
                {error && <p ref={message} tabIndex={-1} className={s.notice} role="alert">{error}</p>}
                <p role="status" id="start-reason" className={s.muted}>{blockedReason}</p>
                <button type="submit" aria-describedby={blockedReason ? "start-reason" : undefined}
                  disabled={!ready} className={c.primary}>Start investigation</button>
              </div>
              </BrowserControls>
            </form>
            <aside aria-label="Scope and privacy" className={c.scope}>
              <h2>Before you start</h2>
              <p><strong>Use a public domain.</strong> The scanner receives the website and visits from its own network. The site and its providers may record the visits.</p>
              <p><strong>No account or installation.</strong> The browser looks for privacy notices, linked vendor and cookie documents, settings and one other public page. It won’t type into forms or sign in.</p>
              <p><strong>How checks are chosen.</strong> Each main condition runs twice. A stated promise, ad route or field name can prompt an extra comparison. If that pair is unused and primary signal tests disagree or have gaps, the scanner may run two additional observation-only visits within the same limit. The report shows which checks ran.</p>
              <p><strong>Location.</strong> The scanner checks its own network at the start and end. A site may classify the location differently. You cannot select a state.</p>
              <p><strong>Planning a retest?</strong> Use the same settings. If the scanner revision changes, you can keep both studies, but the case will withhold the comparison.</p>
              <a href={base + "/investigate/mozilla/"}>Read the Mozilla case study</a>
            </aside>
          </div>}
  </div>;
}

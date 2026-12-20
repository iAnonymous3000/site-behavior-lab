import { useState, type FormEvent } from "react";
import { websiteOrigin } from "@/lib/v3/online/protocol";
import { scanPrefillHref } from "@/lib/scan-prefill";
import { publishedReportLink } from "@/lib/v3/client-urls";
import { LIVE_SCAN_API_BASE, STATIC_EXPORT, LIVE_SCAN_ENABLED } from "../client-runtime";
import s from "./investigate.module.css";

export type PublicAnswer = { domain: string; date: string; id: string; summary: string };

/** Look up only the public index included in the HTML. No suggestions,
 * keystroke requests, paths, credentials or storage. The existing scanner
 * requires a separate, explicit decision to start a live visit. */
export function SiteSearch({ base, index, onSearch }: {
  base: string; index: PublicAnswer[]; onSearch: (active: boolean) => void
}) {
  const [name,setName] = useState("");
  const [domain,setDomain] = useState("");
  const [invalid,setInvalid] = useState(false);
  function change(value:string) {
    setName(value);
    setDomain("");
    setInvalid(false);
    onSearch(Boolean(value.trim()));
  }
  function lookup() {
    const origin = websiteOrigin(name);
    setInvalid(!origin);
    setDomain(origin ? new URL(origin).hostname : "");
  }
  function investigate() {
    const origin = websiteOrigin(name);
    if (name.trim() && !origin) { setInvalid(true); return; }
    window.location.assign(base + "/investigate/live/" + (origin ? "#site=" + encodeURIComponent(origin) : ""));
  }
  const item = index.find(r => r.domain === domain || "www." + r.domain === domain);
  const published = item && publishedReportLink(item.id,{staticExport:STATIC_EXPORT,basePath:base,scanApiBase:LIVE_SCAN_API_BASE});
  const href = domain && scanPrefillHref(websiteOrigin(name) ?? "https://" + domain);
  const mozilla = domain === "mozilla.org" || domain === "www.mozilla.org";
  return <div className={s.siteSearch}>
    <form onSubmit={(e:FormEvent)=>{e.preventDefault(); if (LIVE_SCAN_ENABLED) investigate(); else lookup();}} autoComplete="off">
      <label htmlFor="investigation-name">Find evidence for a website</label>
      <div className={s.actions}>
        <input id="investigation-name" type="text" inputMode="url" autoCapitalize="off" autoComplete="off"
          spellCheck={false} maxLength={269} placeholder="mozilla.org" value={name}
          onChange={e => change(e.currentTarget.value)} />
        {LIVE_SCAN_ENABLED && <button type="submit">Investigate online</button>}
        <button type={LIVE_SCAN_ENABLED ? "button" : "submit"} onClick={LIVE_SCAN_ENABLED ? lookup : undefined}>Find evidence</button>
        {name && <button type="button" onClick={()=>change("")}>Clear search</button>}
      </div>
    </form>
    <div role="status">
      {invalid && <p>Enter a public domain only. Leave out paths, accounts and query strings.</p>}
      {domain && <div>
        <h2><bdi>{domain}</bdi></h2>
        {mozilla && <p><strong>What changed when visitors declined Analytics?</strong> In two tests an earlier cookie
          accompanied scroll events after confirmation. We saw no such events on reopening the settings page.
          {" "}<a href={base + "/investigate/mozilla/"}>Inspect the Mozilla study</a></p>}
        {item && published ? <p>Public scan of {item.domain} · {item.date} UTC. {item.summary}
          {" "}<a href={published.href}>{published.jsonOnly ? "Open source JSON" : "View this scan"}</a></p>
          : <p>No matching public scan in this snapshot. {LIVE_SCAN_ENABLED ? "Choose Investigate online to run fresh checks." : "You can plan a local test below."}</p>}
        {href && LIVE_SCAN_ENABLED && <button type="button" onClick={()=>window.location.assign(base + href)}>Review a new scan</button>}
      </div>}
    </div>
    <div className={s.muted}>Find evidence searches this tab. {LIVE_SCAN_ENABLED && "Investigate online opens a review step. Only submitting it starts visits."}</div>
  </div>;
}

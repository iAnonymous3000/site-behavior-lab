import { SiteChrome } from "@/app/_components/site-chrome";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sitePagesBasePath } from "@/lib/site-url";
import { actions, actionNames, browserGuides, browserRows, browserStudy, guideFor, studies, studyReview, type Study } from "@/lib/v3/cases/action-studies";
import { activityCoverage } from "@/lib/v3/cases/action-evidence";
import { privacyStep, stepsPath } from "@/lib/v3/cases/privacy-steps";
import "@/app/_design/reading-imports";

export const dynamic = "force-static";
export const metadata = publicPageMetadata({
  title: "What changes after a click?",
  description: "Check what stayed in browser history, what happened after cookie choices, and what studies recorded during search, typing and play.",
  path: "/investigate/actions/"
});

const labels = { observed: "Measured", partial: "Partial test", untested: "Choice untested", context: "Operator statement" };
const order = ["consent", ...actions.filter(a => a !== "consent")] as const;

function BannerResults() {
  const pairs = studies.filter(s => s.choices && s.choices.rejectMinusAccept !== null);
  return <>
    <p>Who Gets My Data counted trackers on these homepages in Frankfurt. Each column used a fresh
      browser profile. The two button trials included a reload and scroll.</p>
    <table aria-label="Publisher tracker counts by homepage and choice">
      <thead><tr><th scope="col">Site</th><th scope="col">Before</th><th scope="col">Reject</th><th scope="col">Accept</th></tr></thead>
      <tbody>{pairs.map(s => <tr key={s.id}>
        <th scope="row"><a href={"#" + s.id}>{s.domain}</a></th>
        <td>{s.choices!.before}</td><td>{s.choices!.afterRejectAndReload}</td><td>{s.choices!.afterAcceptAndReload}</td>
      </tr>)}</tbody>
    </table>
    <p>Read across a single row. Zero means the publisher detected no trackers in that trial.
      No trial here independently verified that the setting was saved. Check the dates and limits below.</p>
  </>;
}

function MissedChoices({ records }: { records: Study[] }) {
  return <>
    <h3>When neither button was clicked</h3>
    <p>These older Lab comparisons attempted both choices. Neither visit recorded a click, so any
      difference in requests cannot be attributed to the choice. Check <code>/baseline/consentInteraction</code>{" "}
      and <code>/variant/consentInteraction</code> in the source files.</p>
    <ul>{records.map(s => <li key={s.id} id={s.id}>
      <a href={s.source} rel="noreferrer">{s.domain} · {s.measured?.slice(0, 10)} (JSON)</a> · {s.scope}
    </li>)}</ul>
  </>;
}

function ReadingResults() {
  return <>
    <p>Clearing cookies alone left the page title, address and theme setting in place.
      Clearing local storage as well reset the theme. The history entry stayed.</p>
    <table aria-label="What remained after reading a guide">
      <caption>Profiles with each outcome, out of two trials per action</caption>
      <thead><tr><th scope="col">Action</th><th scope="col">Page in history</th><th scope="col">Theme kept</th></tr></thead>
      <tbody>{browserRows.map(row => <tr key={row.arm}><th scope="row">{row.label}</th>
        <td>{row.firstPageInHistory}/{row.trials}</td><td>{row.themeKept}/{row.trials}</td></tr>)}</tbody>
    </table>
    <p>Our forwarding proxy saw the site name and port in all eight trials, even in isolated sessions.
      The HTTPS tunnel requests did not show the guide’s address path.</p>
    <p>Chrome Help · {browserGuides.map((g, i) => <span key={g.url}>
      {i > 0 && " · "}<a href={g.url} rel="noreferrer">{g.title}</a></span>)}</p>
  </>;
}

function RecordDetails({ study: s }: { study: Study }) {
  const goal = guideFor(s);
  const advice = goal && privacyStep(goal);
  return <article id={s.id}>
    <h3>{s.domain} · {s.title}</h3>
    <p className="eyebrow">{labels[s.coverage]} · {s.measured ? s.measured.slice(0, 10) :
      s.published ? "Published " + s.published : s.kind === "statement" ? "Undated" : "Measurement date unavailable"}</p>
    {s.id === browserStudy.id ? <ReadingResults /> : <p>{s.finding}</p>}
    <p>{s.scope} {s.limit}</p>
    {s.sourceUpdate && <p>
      <a href={s.sourceUpdate.url} rel="noreferrer">{s.sourceUpdate.publisher} update · {s.sourceUpdate.date}</a>
      {" · "}{s.sourceUpdate.note}</p>}
    {s.practicalStep && <p><strong>What you can do</strong> · {s.practicalStep}</p>}
    <p><a href={s.source} rel="noreferrer">{s.publisher}</a> · {s.locator}</p>
    {advice && <details>
      <summary>Privacy checklist · {advice.title}</summary>
      <p>{advice.risk}</p>
      <ol>{advice.checklist.map(item => <li key={item}>{item}</li>)}</ol>
      <p><strong>{advice.finish.question}</strong></p>
      <p>No or unsure · {advice.finish.no}</p>
      <p>{advice.privateCheck}</p>
      <p><a href={sitePagesBasePath() + stepsPath + "#" + advice.goal}>See limits, checks and sources</a></p>
    </details>}
    {s.rows && <details><summary>Check the source rows</summary>
      <ul>{s.rows.map(row => <li key={row}><code>{row}</code></li>)}</ul>
      <p>SHA-256 <code>{s.sha256}</code></p>
    </details>}
  </article>;
}

export default function ActionsPage() {
  const base = sitePagesBasePath();
  const { archive } = activityCoverage();
  const missed = studies.filter(s => s.kind === "lab" && s.action === "consent" && s.coverage === "untested");
  return <SiteChrome activePath="/investigate/" shellClassName="da">
    <div className="legal-page">
      <header id="activities" className="legal-header">
        <p className="eyebrow">Investigation library · Updated {studyReview}</p>
        <h1>What changes after a click?</h1>
        <p>A homepage can load analytics before you choose anything. To check what happens next,
          look for the exact action you care about. Each finding links to its original source.</p>
        <nav className="status-actions" aria-label="Browse by activity">
          <a href={base + stepsPath}>Practical privacy steps</a>
          <a href={"#" + browserStudy.id}>Cookies and browsing history</a>
          {order.map(a => <a key={a} href={"#" + a}>{actionNames[a]}</a>)}
          <a href="#earlier">Earlier visits</a>
        </nav>
      </header>
      {order.map(a => <section key={a} className="legal-section" aria-labelledby={a}>
        <h2 id={a}>{actionNames[a]}</h2>
        {a === "consent" && <BannerResults />}
        {studies.filter(s => s.action === a && !missed.includes(s)).map(s => <RecordDetails key={s.id} study={s} />)}
        {a === "consent" && !!missed.length && <MissedChoices records={missed} />}
        <p><a href="#activities">Back to activities</a></p>
      </section>)}
      <section className="legal-section" aria-labelledby="earlier">
        <h2 id="earlier">Earlier visits</h2>
        <p>The archive adds {archive.additionalSites} sites beyond the current baseline edition.
          Across {archive.attempted} earlier desktop visits, {archive.recorded} had full logs, {archive.partial} had partial logs
          and {archive.withheld} did not support a count. These visits made no banner choice.</p>
        <p>Look up a site in <a href={base + "/investigate/"}>Investigate</a> or open <code>archivedVisits</code> in the{" "}
          <a href={base + "/agents/investigations.json"}>source index (JSON)</a>. Check the date and coverage before citing a visit.
          The older method and outside studies stay separate from the current edition.</p>
        <p><a href={base + "/agents/#connector"}>Use the read-only connector</a> · <a href={base + "/corrections/"}>Check corrections</a></p>
      </section>
    </div>
  </SiteChrome>;
}

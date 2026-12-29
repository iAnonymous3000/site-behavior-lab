import { SiteChrome } from "@/app/_components/site-chrome";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sitePagesBasePath } from "@/lib/site-url";
import { privacyGoals, privacyStep, stepsPath, stepsReviewed } from "@/lib/v3/cases/privacy-steps";
import "@/app/_design/reading-imports";
import "./steps.css";

export const dynamic = "force-static";
export const metadata = publicPageMetadata({
  title: "Practical privacy steps",
  description: "Hide a visit, manage repeated ads or fix a broken page. Check what you might lose before clearing data or changing browser protections.",
  path: stepsPath
});

const steps = privacyGoals.map(privacyStep);

export default function PrivacyStepsPage() {
  const base = sitePagesBasePath();
  return <SiteChrome activePath="/investigate/" shellClassName="da">
    <div className="legal-page privacy-steps">
      <header className="legal-header" id="tasks">
        <p className="eyebrow">Practical privacy · Reviewed <time dateTime={stepsReviewed}>{stepsReviewed}</time></p>
        <h1>Before you change a setting</h1>
        <p>Choose what you want to do. Each guide explains what you could lose, what to try first
          and how to check the result. You can read it without sharing a site or a file.</p>
        <nav aria-label="Choose a privacy task">
          <ol>{steps.map(s => <li key={s.goal}><a href={"#" + s.goal}>{s.title}</a></li>)}</ol>
        </nav>
      </header>
      {steps.map((s, i) => <section key={s.goal} id={s.goal} aria-labelledby={s.goal + "-title"} className="legal-section">
        <p className="eyebrow">Guide {i + 1} of {steps.length}</p>
        <h2 id={s.goal + "-title"}>{s.title}</h2>
        <p>{s.risk}</p>
        <dl>
          <dt>Try this first</dt><dd>{s.first}</dd>
          <dt>Check the result</dt><dd>{s.check}</dd>
          <dt>What this leaves open</dt><dd>{s.limit}</dd>
        </dl>
        <details>
          <summary>Sources for this advice</summary>
          <ul>{s.sources.map(ref => <li key={ref.url}>
            <a href={ref.url} rel="noreferrer">{ref.title}</a>
          </li>)}</ul>
        </details>
        <p className="status-actions"><a href="#tasks">Back to all tasks</a></p>
      </section>)}
      <section className="legal-section">
        <h2>What did a browser actually record?</h2>
        <p>These steps are general advice. For evidence from a specific visit, check the{" "}
          <a href={base + "/investigate/actions/"}>activity library</a> or see{" "}
          <a href={base + "/investigate/actions/#reading-history"}>what stayed in browser history</a>{" "}
          in our trials on two guides.</p>
      </section>
    </div>
  </SiteChrome>;
}

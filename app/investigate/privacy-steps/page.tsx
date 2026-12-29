import { SiteChrome } from "@/app/_components/site-chrome";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sitePagesBasePath } from "@/lib/site-url";
import { privacyGoals, privacyStep, stepsPath, stepsReviewed } from "@/lib/v3/cases/privacy-steps";
import { localChecks } from "@/lib/v3/cases/privacy-outcomes";
import "@/app/_design/reading-imports";
import "./steps.css";

export const dynamic = "force-static";
export const metadata = publicPageMetadata({
  title: "Practical privacy steps",
  description: "Hide a visit, manage repeated ads or fix a broken page. Check what you might lose before clearing data or changing browser protections.",
  path: stepsPath
});

const steps = privacyGoals.map(privacyStep);

// Native disclosures keep the choice on this page. No sign-in, form,
// site address, browser access or client-side state is needed.
function ResultCheck({ step }: { step: typeof steps[number] }) {
  const { finish, goal } = step;
  const name = goal + "-result";
  return <div className="result-check" role="group" aria-labelledby={name}>
    <h3 id={name}>{finish.question}</h3>
    <details name={name}>
      <summary>Yes · What to keep</summary>
      <p>{finish.yes}</p>
    </details>
    <details name={name}>
      <summary>No or unsure · What to try</summary>
      <p>{finish.no}</p>
      <p>{step.privateCheck}</p>
      <blockquote><strong>Example</strong> · {finish.example}</blockquote>
    </details>
  </div>;
}

function BrowserCheck({ goal }: { goal: typeof steps[number]["goal"] }) {
  const test = localChecks.cases.find(c => c.goal === goal);
  if (!test) return null;
  return <details className="browser-check">
    <summary>What happened in our browser test?</summary>
    <p>{test.finding}</p>
    <p>We tried each procedure twice on synthetic pages in fresh Chromium {localChecks.chromium} profiles.
      We did not test any real accounts or websites.</p>
    <p><a href={sitePagesBasePath() + new URL(localChecks.source).pathname}>Read both rounds (JSON)</a>
      {" · "}Sample rows {test.rows.map(p => p.split("/").at(-1)).join(", ")} (counting from zero)</p>
  </details>;
}

export default function PrivacyStepsPage() {
  const base = sitePagesBasePath();
  return <SiteChrome activePath="/investigate/" shellClassName="da">
    <div className="legal-page privacy-steps">
      <header className="legal-header" id="tasks">
        <p className="eyebrow">Practical privacy · Reviewed <time dateTime={stepsReviewed}>{stepsReviewed}</time></p>
        <h1>Before you change a setting</h1>
        <p>Choose a task, try the steps and check the result. Open the answer that fits.
          Your choice stays on this page. You never need to send a screenshot or log.</p>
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
        </dl>
        <ResultCheck step={s} />
        <p><strong>Limits</strong> · {s.limit}</p>
        <BrowserCheck goal={s.goal} />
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

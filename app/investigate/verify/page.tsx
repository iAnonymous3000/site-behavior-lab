import { SiteChrome } from "@/app/_components/site-chrome";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sitePagesBasePath } from "@/lib/site-url";
import { caseRows } from "@/lib/v3/cases/rows";
import { cases } from "@/lib/v3/cases/questions";
import { reviewMetadata } from "@/lib/v3/cases/library";
import { Practice } from "./practice";
import s from "../investigate.module.css";
import c from "../case.module.css";

export const dynamic = "force-static";
export const metadata = publicPageMetadata({
  title: "Check a privacy finding",
  description: "Use ten real examples to decide what a browser recording can establish, verify the original bytes and check the reasoning.",
  path: "/investigate/verify/"
});

export default function Page() {
  const base = sitePagesBasePath();
  return <SiteChrome activeSection="/investigate/" shellClassName="da">
    <div className={s.desk}>
      <header className={s.intro}>
        <a href={base + "/investigate/"}>Investigate a website</a>
        <h1>Check a finding yourself</h1>
        <p>Read a claim and open the evidence below it. Decide whether the record supports it,
          contradicts it or leaves it unresolved. Then compare your reasoning with the review.</p>
      </header>
      <Practice base={base} rows={caseRows()} archived={cases.filter(item => reviewMetadata(item).archived).map(item => item.slug)} />
      <section className={c.review}>
        <h2>Three checks before sharing a finding</h2>
        <ol>
          <li><strong>Check the file.</strong> Compare its SHA-256 digest with a separately obtained copy.
            For a signed investigation, verify the signature and confirm the issuer’s key independently.</li>
          <li><strong>Check the measurement.</strong> Match the domain, date, browser, settings and exact requests.
            Look for a failed visit, missing coverage or an unconfirmed choice.</li>
          <li><strong>Check the interpretation.</strong> Read linked notices and exceptions. Ask what else
            could explain the result. Check <a href={base + "/corrections/"}>corrections</a> and seek a response before publication.</li>
        </ol>
        <p>These ten public examples were selected for practice. They cannot measure general accuracy or
          show how well an AI assistant performs on new cases. The{" "}
          <a href="https://github.com/iAnonymous3000/site-behavior-lab/blob/main/research/investigation-evaluation.md" rel="noreferrer">evaluation protocol</a>{" "}
          separates reading the evidence from gathering it.</p>
        <p>For a worked example with the full test plans, see the{" "}
          <a href={base + "/investigate/mozilla/"}>Mozilla investigation</a>.</p>
      </section>
    </div>
  </SiteChrome>;
}

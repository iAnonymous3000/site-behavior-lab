import { notFound } from "next/navigation";
import { SiteChrome } from "@/app/_components/site-chrome";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sitePagesBasePath } from "@/lib/site-url";
import { lookup, reviewMetadata } from "@/lib/v3/cases/library";
import { cases, reviewPath } from "@/lib/v3/cases/questions";
import { caseRows } from "@/lib/v3/cases/rows";
import { ReviewCards } from "../../review-card";
import s from "../../investigate.module.css";

export const dynamicParams = false;
export const generateStaticParams = () => cases.map(({ slug }) => ({ slug }));
type Args = { params: Promise<{ slug: string }> };
async function current({ params }: Args) {
  const { slug } = await params;
  return cases.find(item => item.slug === slug) ?? notFound();
}
export async function generateMetadata(args: Args) {
  const item = await current(args);
  return publicPageMetadata({ title: item.domain + " privacy investigation",
    description: item.questions[0].question + " " + item.questions[0].answer, path: reviewPath(item) });
}
export default async function Page(args: Args) {
  const item = await current(args);
  const base = sitePagesBasePath();
  return <SiteChrome activeSection="/investigate/" shellClassName="da">
    <div className={s.desk}>
      <div className={s.links}><a href={base + "/investigate/"}>Investigate a website</a> · {item.domain}</div>
      <ReviewCards item={item} {...reviewMetadata(item)} base={base} agency={lookup(item.domain).federal?.agency} rows={caseRows()[item.slug]} expanded />
      <nav aria-label="Other investigations" className={s.links}>
        {cases.filter(c => c !== item).map(c => <a key={c.slug} href={base + reviewPath(c)}>{c.domain} · {c.title}</a>)}
      </nav>
    </div>
  </SiteChrome>;
}

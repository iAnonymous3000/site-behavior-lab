import { SiteChrome } from "@/app/_components/site-chrome";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { sitePagesBasePath } from "@/lib/site-url";
import { LiveInvestigation } from "./live-investigation";

export const dynamic = "force-static";
export const metadata = publicPageMetadata({
  path: "/investigate/live/",
  title: "Investigate a website online",
  description: "Compare a website’s default behavior with privacy signals and supported refusals. Inspect requests, revisit saved choices and download the evidence."
});

export default function InvestigateLivePage() {
  return <SiteChrome activeSection="/investigate/" shellClassName="da">
    <LiveInvestigation base={sitePagesBasePath()} />
  </SiteChrome>;
}

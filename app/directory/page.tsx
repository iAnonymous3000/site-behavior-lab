import { publicPageMetadata } from "@/lib/seo-metadata";
import { DirectoryIndex } from "./directory-index";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  title: "Directory of scanned sites",
  description:
    "Find current v3 reports and historical site profiles. Filter by privacy signals or browse archived visits by category.",
  path: "/directory/"
});

export default function DirectoryPage() {
  return <DirectoryIndex page={1} />;
}

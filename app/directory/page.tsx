import { publicPageMetadata } from "@/lib/seo-metadata";
import { DirectoryIndex, directoryMetadata } from "./directory-index";

export const dynamic = "force-static";

export const metadata = publicPageMetadata({
  ...directoryMetadata,
  path: "/directory/"
});

export default function DirectoryPage() {
  return <DirectoryIndex page={1} />;
}
